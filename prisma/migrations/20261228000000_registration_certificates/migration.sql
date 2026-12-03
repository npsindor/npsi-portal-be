-- Membership registration certificates (approved families and students) and their admin settings. New tables only.

CREATE TABLE IF NOT EXISTS `registration_certificates` (
    `id` VARCHAR(64) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `record_id` VARCHAR(64) NOT NULL,
    `token` VARCHAR(64) NOT NULL,
    `emailed_at` DATETIME(0) NULL,
    `emailed_to` VARCHAR(255) NULL,
    `email_status` VARCHAR(16) NULL,
    `email_detail` VARCHAR(255) NULL,
    `whatsapp_at` DATETIME(0) NULL,
    `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `registration_certificates_token_key`(`token`),
    UNIQUE INDEX `registration_certificates_record_key`(`kind`, `record_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `certificate_settings` (
    `id` VARCHAR(16) NOT NULL DEFAULT 'default',
    `auto_email` BOOLEAN NOT NULL DEFAULT true,
    `certify_line` VARCHAR(200) NOT NULL,
    `body_line_1` VARCHAR(300) NOT NULL,
    `body_line_2` VARCHAR(300) NOT NULL,
    `signatory_title` VARCHAR(120) NOT NULL,
    `signatory_name` VARCHAR(120) NULL,
    `updated_by_id` VARCHAR(64) NULL,
    `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
