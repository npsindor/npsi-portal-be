-- The Sangathan's automatic birthday greetings (email, SMS): the admin-edited texts and a log of what was sent.
-- New tables only; nothing existing is changed.

CREATE TABLE IF NOT EXISTS `birthday_greeting_settings` (
    `id` VARCHAR(16) NOT NULL DEFAULT 'default',
    `email_enabled` BOOLEAN NOT NULL DEFAULT true,
    `sms_enabled` BOOLEAN NOT NULL DEFAULT true,
    `send_hour` INTEGER NOT NULL DEFAULT 8,
    `email_subject` VARCHAR(200) NOT NULL,
    `email_body` TEXT NOT NULL,
    `sms_text` VARCHAR(500) NOT NULL,
    `updated_by_id` VARCHAR(64) NULL,
    `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `birthday_greetings` (
    `id` VARCHAR(64) NOT NULL,
    `member_id` VARCHAR(64) NOT NULL,
    `family_id` VARCHAR(64) NOT NULL,
    `birthday_date` DATE NOT NULL,
    `channel` VARCHAR(16) NOT NULL,
    `recipient` VARCHAR(255) NULL,
    `sent_to_head` BOOLEAN NOT NULL DEFAULT false,
    `status` VARCHAR(16) NOT NULL,
    `detail` VARCHAR(255) NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `birthday_greetings_member_day_channel_key`(`member_id`, `birthday_date`, `channel`),
    INDEX `birthday_greetings_day_idx`(`birthday_date`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Match the collation of family_members.id (legacy databases: utf8mb4_bin) before adding the foreign key.
SET @greeting_member_collation = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'family_members' AND COLUMN_NAME = 'id');
SET @greeting_sql = CONCAT('ALTER TABLE `birthday_greetings` MODIFY `member_id` VARCHAR(64) CHARACTER SET utf8mb4 COLLATE ', @greeting_member_collation, ' NOT NULL');
PREPARE greeting_stmt FROM @greeting_sql;
EXECUTE greeting_stmt;
DEALLOCATE PREPARE greeting_stmt;

ALTER TABLE `birthday_greetings` ADD CONSTRAINT `birthday_greetings_member_fkey` FOREIGN KEY (`member_id`) REFERENCES `family_members` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
