-- The IP address each new feedback / Contact Us message was sent from, shown to admins only.
ALTER TABLE `feedback` ADD COLUMN `submitter_ip` VARCHAR(45) NULL;
