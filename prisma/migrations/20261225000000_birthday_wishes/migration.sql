-- Birthday wishes sent from the home page "Today Birthday" cards to one family member (by member id).
-- New table only; nothing existing is changed. user ids are plain columns (no FK to the legacy users table).

CREATE TABLE IF NOT EXISTS `birthday_wishes` (
    `id` VARCHAR(64) NOT NULL,
    `recipient_member_id` VARCHAR(64) NOT NULL,
    `recipient_family_id` VARCHAR(64) NOT NULL,
    `birthday_date` DATE NOT NULL,
    `sender_type` VARCHAR(16) NOT NULL,
    `sender_name` VARCHAR(120) NOT NULL,
    `sender_user_id` VARCHAR(64) NULL,
    `sender_member_id` VARCHAR(64) NULL,
    `sender_family_id` VARCHAR(64) NULL,
    `message` TEXT NOT NULL,
    `ip_address` VARCHAR(45) NULL,
    `client_request_id` VARCHAR(64) NOT NULL,
    `moderation_status` VARCHAR(16) NOT NULL DEFAULT 'VISIBLE',
    `moderated_by_id` VARCHAR(64) NULL,
    `moderated_at` DATETIME(0) NULL,
    `moderation_note` VARCHAR(500) NULL,
    `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `birthday_wishes_client_request_key`(`client_request_id`),
    INDEX `birthday_wishes_recipient_idx`(`recipient_member_id`, `moderation_status`, `created_at`),
    INDEX `birthday_wishes_family_idx`(`recipient_family_id`, `created_at`),
    INDEX `birthday_wishes_created_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Match the collation of family_members.id before adding the foreign keys: imported (legacy) databases use
-- utf8mb4_bin, fresh databases (0_init) use utf8mb4_unicode_ci.
SET @wish_member_collation = (SELECT COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'family_members' AND COLUMN_NAME = 'id');
SET @wish_sql = CONCAT('ALTER TABLE `birthday_wishes` MODIFY `recipient_member_id` VARCHAR(64) CHARACTER SET utf8mb4 COLLATE ', @wish_member_collation, ' NOT NULL');
PREPARE wish_stmt FROM @wish_sql;
EXECUTE wish_stmt;
DEALLOCATE PREPARE wish_stmt;
SET @wish_sql = CONCAT('ALTER TABLE `birthday_wishes` MODIFY `sender_member_id` VARCHAR(64) CHARACTER SET utf8mb4 COLLATE ', @wish_member_collation, ' NULL');
PREPARE wish_stmt FROM @wish_sql;
EXECUTE wish_stmt;
DEALLOCATE PREPARE wish_stmt;

ALTER TABLE `birthday_wishes` ADD CONSTRAINT `birthday_wishes_recipient_fkey` FOREIGN KEY (`recipient_member_id`) REFERENCES `family_members` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `birthday_wishes` ADD CONSTRAINT `birthday_wishes_sender_member_fkey` FOREIGN KEY (`sender_member_id`) REFERENCES `family_members` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
