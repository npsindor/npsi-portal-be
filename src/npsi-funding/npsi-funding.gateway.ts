import crypto from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ApiError } from "../common/filters/api-error.js";
import { AppConfigService } from "../config/app-config.service.js";
import { checkoutSignature, checkoutSignatureValid } from "./npsi-funding.rules.js";

// The payment gateway behind NPSI Funding. RAZORPAY: the Sangathan's Razorpay account (test or live keys), called over
// its REST API (no SDK). SIMULATED: only when no keys are set and APP_ENV is development or test — a stand-in with the
// same steps (order → checkout → signed answer → server check), so the module can be tried without money. Production
// never uses it.
export type GatewayName = "RAZORPAY" | "SIMULATED";

export interface GatewayOrder {
  orderId: string;
}
// The gateway's own record of a payment (server-side check; never what the browser says).
export interface GatewayPayment {
  id: string;
  orderId: string | null;
  amountPaise: number;
  currency: string;
  status: string; // created | authorized | captured | refunded | failed
  method: string | null;
  errorDescription: string | null;
}
export interface GatewayRefund {
  id: string;
  amountPaise: number;
  status: string;
}

export const GATEWAY_UNAVAILABLE = "Online payment is not available right now. Please try again later.";
export const GATEWAY_FAILED = "The payment gateway could not be reached. Please try again in a few minutes.";
// The secret the simulated gateway signs with (it never handles money, so a fixed value is fine).
export const SIMULATED_SECRET = "npsi-simulated-gateway";
const API = "https://api.razorpay.com/v1";

@Injectable()
export class FundingGateway {
  // The simulated gateway's payments, so a "fetch" can answer like Razorpay's (kept in memory; development only).
  private readonly simulated = new Map<string, GatewayPayment>();

  constructor(private readonly config: AppConfigService) {}

  get name(): GatewayName | null {
    const { keyId, keySecret } = this.config.razorpay;
    if (keyId && keySecret) return "RAZORPAY";
    return ["development", "test", "contract"].includes(this.config.appEnv) ? "SIMULATED" : null;
  }
  get keyId(): string | null {
    return this.name === "RAZORPAY" ? (this.config.razorpay.keyId ?? null) : null;
  }
  get testMode(): boolean {
    return this.name !== "RAZORPAY" || String(this.config.razorpay.keyId).startsWith("rzp_test_");
  }
  get webhookSecret(): string | undefined {
    return this.config.razorpay.webhookSecret;
  }

  private require(): GatewayName {
    const name = this.name;
    if (!name) throw new ApiError(503, GATEWAY_UNAVAILABLE);
    return name;
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const { keyId, keySecret } = this.config.razorpay;
    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        method,
        headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      console.error("[npsi-funding] gateway unreachable:", error instanceof Error ? error.message : error);
      throw new ApiError(502, GATEWAY_FAILED);
    }
    const json = (await response.json().catch(() => ({}))) as T & { error?: { description?: string } };
    if (!response.ok) {
      console.error(`[npsi-funding] gateway ${method} ${path.split("/")[1]} → ${response.status}: ${json?.error?.description ?? "no description"}`);
      throw new ApiError(502, GATEWAY_FAILED);
    }
    return json;
  }

  async createOrder(reference: string, amountPaise: number, notes: Record<string, string>): Promise<GatewayOrder> {
    if (this.require() === "SIMULATED") return { orderId: `order_sim_${crypto.randomBytes(7).toString("hex")}` };
    const order = await this.call<{ id: string }>("POST", "/orders", { amount: amountPaise, currency: "INR", receipt: reference, notes });
    return { orderId: order.id };
  }

  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean {
    const name = this.require();
    return checkoutSignatureValid(orderId, paymentId, signature, name === "SIMULATED" ? SIMULATED_SECRET : String(this.config.razorpay.keySecret));
  }

  // The simulated checkout: what Razorpay Checkout would hand the browser after a successful payment.
  simulatedCheckout(orderId: string, amountPaise: number): { paymentId: string; signature: string } {
    const paymentId = `pay_sim_${crypto.randomBytes(7).toString("hex")}`;
    this.simulated.set(paymentId, { id: paymentId, orderId, amountPaise, currency: "INR", status: "captured", method: "upi", errorDescription: null });
    return { paymentId, signature: checkoutSignature(orderId, paymentId, SIMULATED_SECRET) };
  }

  async fetchPayment(paymentId: string): Promise<GatewayPayment> {
    if (this.require() === "SIMULATED") {
      const payment = this.simulated.get(paymentId);
      if (!payment) throw new ApiError(400, "This payment was not found at the payment gateway.");
      return payment;
    }
    const raw = await this.call<{
      id: string;
      order_id?: string;
      amount: number;
      currency: string;
      status: string;
      method?: string;
      error_description?: string;
    }>("GET", `/payments/${encodeURIComponent(paymentId)}`);
    return {
      id: raw.id,
      orderId: raw.order_id ?? null,
      amountPaise: Number(raw.amount),
      currency: raw.currency,
      status: raw.status,
      method: raw.method ?? null,
      errorDescription: raw.error_description ?? null,
    };
  }

  // An authorized (not yet captured) payment is captured, so the money is actually collected.
  async capture(payment: GatewayPayment): Promise<GatewayPayment> {
    if (payment.status !== "authorized") return payment;
    if (this.require() === "SIMULATED") return { ...payment, status: "captured" };
    await this.call("POST", `/payments/${encodeURIComponent(payment.id)}/capture`, { amount: payment.amountPaise, currency: payment.currency });
    return { ...payment, status: "captured" };
  }

  async refund(paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<GatewayRefund> {
    if (this.require() === "SIMULATED") return { id: `rfnd_sim_${crypto.randomBytes(7).toString("hex")}`, amountPaise, status: "processed" };
    const refund = await this.call<{ id: string; amount: number; status: string }>("POST", `/payments/${encodeURIComponent(paymentId)}/refund`, {
      amount: amountPaise,
      notes,
    });
    return { id: refund.id, amountPaise: Number(refund.amount), status: refund.status };
  }
}
