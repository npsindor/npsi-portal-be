-- Rollback of prisma/migrations/20270101000000_npsi_funding (NPSI Funding). Removes the module's three tables and the
-- migration record; nothing else is touched. ALL FUNDING PAYMENT RECORDS ARE LOST: export them first
-- (Admin → NPSI Funding → All Contributions → Export) or back up the tables:
--   mysqldump <database> npsi_funding_payments npsi_funding_audit_logs npsi_funding_settings > npsi_funding_backup.sql
-- Run with: mysql <database> < prisma/rollbacks/20270101000000_npsi_funding.down.sql
-- Then deploy a build without the module (the app re-applies the migration on startup otherwise).
DROP TABLE IF EXISTS `npsi_funding_audit_logs`;
DROP TABLE IF EXISTS `npsi_funding_payments`;
DROP TABLE IF EXISTS `npsi_funding_settings`;
DELETE FROM `_prisma_migrations` WHERE `migration_name` = '20270101000000_npsi_funding';
