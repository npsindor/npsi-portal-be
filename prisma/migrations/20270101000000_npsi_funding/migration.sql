-- NPSI Funding: monthly contributions (₹500 / ₹1,000) by Core Team members, paid online (Razorpay), approved by the
-- super admin. New tables only; existing tables are not touched. user / member / family ids are plain columns (no FK
-- to the legacy tables, whose collation differs between databases), as in rental_listings.
-- Rollback: prisma/rollbacks/20270101000000_npsi_funding.down.sql

-- One row per payment attempt (kind PAYMENT) or money adjustment (kind REFUND / REVERSAL, negative amount, linked to
-- the payment it adjusts). payment_status (what the gateway says) and approval_status (the admin's decision) are kept
-- apart. active_key = "<user id>:<YYYY-MM>" while an attempt is open, paid-and-pending or approved, else NULL: the
-- unique index allows one such contribution per member per month, and a retry after a failure or rejection.
CREATE TABLE IF NOT EXISTS `npsi_funding_payments` (
    `id` VARCHAR(64) NOT NULL,
    `reference` VARCHAR(24) NOT NULL,
    `kind` VARCHAR(16) NOT NULL DEFAULT 'PAYMENT',
    `adjusts_payment_id` VARCHAR(64) NULL,
    `user_id` VARCHAR(64) NOT NULL,
    `member_id` VARCHAR(64) NULL,
    `membership_id` VARCHAR(255) NULL,
    `family_id` VARCHAR(255) NULL,
    `member_name` VARCHAR(255) NOT NULL,
    `member_mobile` VARCHAR(10) NULL,
    `member_email` VARCHAR(255) NULL,
    `amount` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL DEFAULT 'INR',
    `period_year` SMALLINT NOT NULL,
    `period_month` TINYINT NOT NULL,
    `gateway` VARCHAR(16) NOT NULL,
    `gateway_order_id` VARCHAR(64) NULL,
    `gateway_payment_id` VARCHAR(64) NULL,
    `gateway_refund_id` VARCHAR(64) NULL,
    `payment_method` VARCHAR(32) NULL,
    `payment_status` VARCHAR(20) NOT NULL DEFAULT 'CREATED',
    `approval_status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    `active_key` VARCHAR(80) NULL,
    `idempotency_key` VARCHAR(64) NULL,
    `refunded_amount` INTEGER NOT NULL DEFAULT 0,
    `failure_reason` VARCHAR(500) NULL,
    `rejection_reason` VARCHAR(500) NULL,
    `admin_remarks` VARCHAR(500) NULL,
    `reviewed_by_id` VARCHAR(64) NULL,
    `reviewed_at` DATETIME(0) NULL,
    `paid_at` DATETIME(0) NULL,
    `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `npsi_funding_payments_reference_key`(`reference`),
    UNIQUE INDEX `npsi_funding_payments_active_key`(`active_key`),
    UNIQUE INDEX `npsi_funding_payments_gateway_order_key`(`gateway_order_id`),
    UNIQUE INDEX `npsi_funding_payments_gateway_payment_key`(`gateway_payment_id`),
    UNIQUE INDEX `npsi_funding_payments_gateway_refund_key`(`gateway_refund_id`),
    UNIQUE INDEX `npsi_funding_payments_idempotency_key`(`user_id`, `idempotency_key`),
    INDEX `npsi_funding_payments_period_idx`(`period_year`, `period_month`, `approval_status`),
    INDEX `npsi_funding_payments_status_idx`(`payment_status`, `approval_status`, `created_at`),
    INDEX `npsi_funding_payments_user_idx`(`user_id`, `created_at`),
    INDEX `npsi_funding_payments_adjusts_idx`(`adjusts_payment_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Every change to a payment: who (member, admin, gateway webhook, system), from which state to which, and why.
-- gateway_event_id is the webhook's event id: a webhook delivered twice is recorded (and acted on) once.
CREATE TABLE IF NOT EXISTS `npsi_funding_audit_logs` (
    `id` VARCHAR(64) NOT NULL,
    `payment_id` VARCHAR(64) NULL,
    `action` VARCHAR(40) NOT NULL,
    `actor_type` VARCHAR(16) NOT NULL,
    `actor_id` VARCHAR(64) NULL,
    `from_status` VARCHAR(48) NULL,
    `to_status` VARCHAR(48) NULL,
    `remarks` VARCHAR(500) NULL,
    `data` JSON NULL,
    `gateway_event_id` VARCHAR(80) NULL,
    `ip` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `npsi_funding_audit_logs_event_key`(`gateway_event_id`),
    INDEX `npsi_funding_audit_logs_payment_idx`(`payment_id`, `created_at`),
    INDEX `npsi_funding_audit_logs_created_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Module settings, one row per key (JSON value), changed by the super admin.
CREATE TABLE IF NOT EXISTS `npsi_funding_settings` (
    `key` VARCHAR(64) NOT NULL,
    `value` JSON NOT NULL,
    `updated_by_id` VARCHAR(64) NULL,
    `updated_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO `npsi_funding_settings` (`key`, `value`) VALUES
    ('enabled', 'true'),
    ('amounts', '[500, 1000]'),
    ('eligibility', '"CORE_TEAM"'),
    ('purpose', '"NPSI monthly contribution"'),
    ('receiptNote', '"Thank you for supporting NPS Indore."');
