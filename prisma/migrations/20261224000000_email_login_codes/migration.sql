-- Login or Sign up by email: a code can be sent to an email that has no account yet, so challenges are keyed by email too.
ALTER TABLE `otp_challenges` MODIFY `mobile_digits` VARCHAR(10) NULL, ADD COLUMN `email` VARCHAR(255) NULL;
CREATE INDEX `otp_challenges_email_purpose_created_at_idx` ON `otp_challenges`(`email`, `purpose`, `created_at`);
