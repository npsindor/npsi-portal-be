-- A member's contact added by a family login for someone outside the family links no login until that person accepts.
-- Existing members keep linking as before (false).
ALTER TABLE `family_members` ADD COLUMN `link_pending` BOOLEAN NOT NULL DEFAULT false;
