-- Marriage anniversary on family members (optional), and which occasion a home page wish was for.
ALTER TABLE `family_members` ADD COLUMN `anniversary_date` DATE NULL;
ALTER TABLE `birthday_wishes` ADD COLUMN `occasion` VARCHAR(16) NOT NULL DEFAULT 'BIRTHDAY';
