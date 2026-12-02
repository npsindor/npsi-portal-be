-- A random token for the membership card's QR code: family ids are sequential, so the public card check uses this instead.
ALTER TABLE `families` ADD COLUMN `verify_token` VARCHAR(64) NULL;
UPDATE `families` SET `verify_token` = SHA2(CONCAT(UUID(), RAND(), `id`), 256) WHERE `verify_token` IS NULL;
CREATE UNIQUE INDEX `families_verify_token_key` ON `families`(`verify_token`);
