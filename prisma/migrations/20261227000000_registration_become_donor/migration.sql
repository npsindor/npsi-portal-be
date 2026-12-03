-- Registration form: "I want to become a blood donor". Only applicants who tick it join the Blood Donor list on
-- approval (before, every approved registration with a blood group was added).
ALTER TABLE `applications` ADD COLUMN `become_donor` BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE `student_applications` ADD COLUMN `become_donor` BOOLEAN NOT NULL DEFAULT false;
