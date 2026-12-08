# NPSI Funding — monthly Core Team contributions

NPSI Core Team members pay a monthly contribution of ₹500 or ₹1,000 online. The super admin verifies, approves or
rejects, refunds, and reports. Approved on 2026-12-08 with these choices: MySQL (the portal's database), the portal's
Tailwind design, and Razorpay (test mode until the live account is approved).

## Who may pay

- **Default:** a login with an approved application in the Core Team section (Become a Member → Core Team). The match
  is by user, linked member card, or verified mobile. Older `core_team_members` rows linked to a member also count.
- **Alternative:** Admin → NPSI Funding → Funding Settings → "Who may pay" can switch this to every registered family
  member.
- **Identity:** the member, member ID and family ID always come from the login on the server, never from the request.
  Each payment keeps a copy of them, so history stays correct if the member's record changes later.
- **Admin accounts** don't pay from the admin login.

## Flow

1. **Order.** `POST /npsi-funding/orders { amount, year?, month?, idempotencyKey }` creates the row (`CREATED`/`PENDING`)
   and a Razorpay order. It answers with what Checkout needs.
2. **Checkout.** The browser opens Razorpay Checkout, which returns `razorpay_payment_id` and `razorpay_signature`.
3. **Verification.** `POST /npsi-funding/orders/:id/verifications`:
   - checks the signature (HMAC-SHA256 of `order_id|payment_id` with the key secret);
   - fetches the payment from Razorpay;
   - captures it if it is only authorized;
   - checks the order, amount and currency.

   Only then is it `PAID`, and its approval is still `PENDING`.
4. **Webhook.** `POST /npsi-funding/webhooks/razorpay`, signed with `RAZORPAY_WEBHOOK_SECRET` over the raw body. It
   records payments whose browser never came back (`payment.captured`, `order.paid`), plus `payment.failed` and
   `refund.processed`. Each event ID is acted on once.
5. **Super admin decision.** Approve, or reject with a required reason. The member gets an in-app notice and an email
   (when SMTP is set up). A receipt PDF is available once the payment is approved.
6. **Refund or reversal.** A refund goes through Razorpay; a reversal is recorded only (for example a bank chargeback).
   Either one adds an **adjustment row** with a negative amount, linked to the payment. The payment's `refundedAmount`
   and `paymentStatus` follow (`PARTIALLY_REFUNDED` / `REFUNDED`).

`paymentStatus` (the gateway's: `CREATED`, `PAID`, `FAILED`, `ABANDONED`, `REFUNDED`, `PARTIALLY_REFUNDED`) and
`approvalStatus` (the admin's: `PENDING`, `APPROVED`, `REJECTED`; `NOT_REQUIRED` for adjustments) are kept separate.

## Monthly rules

- **One contribution per member per month.** `active_key = "<user id>:<YYYY-MM>"` is set while a payment is open,
  paid-and-pending or approved, and a unique index enforces it. Failed, abandoned, rejected and fully refunded payments
  clear it, so the member can retry.
- **Allowed months:** the current month, or a missed month of this year or last year. Never a future month. Months
  follow India time.
- **Repeat clicks:** the same `idempotencyKey` returns the same order. An unpaid order for the month with the same
  amount is reused for 30 minutes. Concurrent clicks end up with one order, through the unique index.
- **Abandoned orders:** unpaid orders older than 2 hours become `ABANDONED`.
- **Late payments:** a payment captured after its order was closed takes the month back if it is free. If another
  payment already holds the month, the late one is automatically rejected as a duplicate to be refunded (`SYSTEM` in
  the audit log).

## Tables (migration `20270101000000_npsi_funding`)

| Table | Purpose |
|---|---|
| `npsi_funding_payments` | One row per payment attempt (`kind = PAYMENT`) or adjustment (`REFUND` / `REVERSAL`). Holds the member, member ID, family ID, mobile and email as they were at payment time; amount; period; gateway order, payment and refund IDs; both statuses; `active_key`; `idempotency_key`; refunded total; reasons; reviewer; timestamps. Unique: reference, active_key, gateway order / payment / refund IDs, (user, idempotency key). |
| `npsi_funding_audit_logs` | Every change: action, actor (MEMBER / ADMIN / GATEWAY / SYSTEM), from → to status, remarks, JSON data, IP, millisecond time. `gateway_event_id` is unique, so a repeated webhook is recorded once. |
| `npsi_funding_settings` | Key → JSON: `enabled`, `amounts`, `eligibility`, `purpose`, `receiptNote`. |

- The module adds new tables only; no existing table is changed.
- Members and families are referenced by ID, the way the rental-listing tables do it.
- **Rollback:** `prisma/rollbacks/20270101000000_npsi_funding.down.sql`. Export or back up the data first; the script
  explains how.

## API (`/api/v1/npsi-funding`)

**Member** (logged in):

| Method | Path | |
|---|---|---|
| GET | `/me?year=` | May I pay, amounts, gateway (test / live), the year's 12 months, my payments |
| POST | `/orders` | Start a contribution → `{ payment, checkout }` |
| POST | `/orders/:id/verifications` | Checkout's answer → payment (`PAID`, awaiting approval) |
| POST | `/orders/:id/failures` | Checkout failed or was closed → the order is closed |
| POST | `/orders/:id/simulated-payments` | Development, test and contract servers without keys only |
| GET | `/payments/:id/receipt` | PDF receipt (approved only) |

**Gateway:**

| Method | Path | |
|---|---|---|
| POST | `/webhooks/razorpay` | Signed with `RAZORPAY_WEBHOOK_SECRET` |

**Super admin:**

| Method | Path | |
|---|---|---|
| GET | `/admin/dashboard?year=` | Year totals, this month, pending verification, recent |
| GET | `/admin/payments?approval=&payment=&kind=&year=&month=&amount=&q=&sort=&direction=&page=&pageSize=` | Searchable, sortable, filterable table |
| GET | `/admin/payments/:id` | Payment, adjustments, audit log, member history |
| POST | `/admin/payments/:id/reviews` | `{ decision: APPROVED \| REJECTED, reason }` (reason required to reject) |
| POST | `/admin/payments/:id/adjustments` | `{ type: REFUND \| REVERSAL, amount?, reason }` |
| POST | `/admin/payments/:id/reconciliations` | `{ gatewayPaymentId }`: check an open order with Razorpay |
| GET | `/admin/payments/:id/receipt` | A member's receipt |
| GET | `/admin/reports?year=` · `/admin/reports/pdf?year=` | Monthly, yearly, amount-wise and member-wise; PDF |
| GET | `/admin/audit-logs?paymentId=&page=` | Audit log |
| GET / PUT | `/admin/settings` | Settings and gateway state |

Every error is `{ "error": "<message>" }`. The full schema is in `docs/openapi.json` (Swagger: `/api/docs`).

**Rate limits:**

- Starting, verifying and closing payments: 60 per 15 minutes per IP.
- Webhook: 300 per minute per IP.

## Frontend

- **`/core-team`:** a Monthly Funding section with Pay ₹500 / Pay ₹1,000, the member's details, a confirmation, and
  the latest history.
- **`/portal/npsi-funding`** (My NPSI Funding): pay, the year's months, transaction history and receipts.
- **Admin → NPSI Funding** (super admin only), with these pages:
  - Dashboard
  - All Contributions
  - Pending Verification
  - Approved Payments
  - Rejected Payments
  - Monthly Reports, with Excel, CSV and PDF export plus the server PDF
  - Funding Settings
  - Audit Log
- **CSP** (`public/.htaccess`) allows Razorpay Checkout: script `checkout.razorpay.com`, frames `api.razorpay.com` and
  `checkout.razorpay.com`, connect `api.razorpay.com` and `lumberjack.razorpay.com`.

## Going live

1. **Get the test keys.** Razorpay Dashboard → Account & Settings → API Keys → test keys (`rzp_test_…`). Put them in
   `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in the server's environment (never in git).
2. **Add the webhook.** Razorpay Dashboard → Webhooks:
   - URL: `https://<api host>/api/v1/npsi-funding/webhooks/razorpay`
   - Events: `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`
   - Put the webhook secret in `RAZORPAY_WEBHOOK_SECRET`.
3. **Test.** Pay with Razorpay's test cards or UPI, then approve, reject and refund under Admin → NPSI Funding.
4. **Switch to live.** Once the live account is approved, replace the keys and the webhook secret with the live ones.
   Funding Settings then shows "Razorpay LIVE".

Without keys:

- **Production** offers no online payment; the member sees "Online payment is not available right now".
- **Development, test and contract servers** use a built-in simulated gateway that moves no money. Pages and receipts
  say "TEST MODE".

## Tests

- **Unit** (`src/npsi-funding/npsi-funding.rules.spec.ts`): months in India time, allowed months, the one-per-month
  key, checkout and webhook signatures, refund status, year totals, month states.
- **Contract** (`tests/contract/contract.test.mjs`, "NPSI Funding"), on a real database:
  - eligibility and amounts;
  - idempotency and 5 concurrent clicks resulting in one order;
  - a wrong signature;
  - PAID → approve → receipt PDF;
  - partial and full refund, after which the month can be paid again;
  - a failed checkout and a rejection, then a retry;
  - signed webhooks: a bad signature, an event sent twice, a wrong amount, a late duplicate auto-rejected, a refund
    recorded once;
  - reports and PDF;
  - settings and the audit log.
- **Browser** (`tests/browser/npsi-funding.spec.js`, all 5 browsers):
  - the visitor, non-member and member views on `/core-team`;
  - a test payment, a failed payment, and Razorpay Checkout;
  - My NPSI Funding and the receipt;
  - Hindi, and the phone layout;
  - the admin dashboard, approve and reject with a reason, filters, sort and search, the payment dialog with the audit
    log and a refund, reports and PDF, settings;
  - a member blocked from the admin pages.

  `csp.spec.js` covers `/core-team` and the admin pages.
