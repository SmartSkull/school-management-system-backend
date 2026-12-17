-- The CBT score belongs to the 60-mark exam, not the 40-mark test:
-- exam = CBT score (cbtMax) + another exam (examMax), with cbtMax + examMax = 60.
ALTER TABLE `School`
  CHANGE COLUMN `testMax` `examMax` INT NOT NULL DEFAULT 30,
  MODIFY COLUMN `cbtMax` INT NOT NULL DEFAULT 30;

-- Rows saved for the old 40-mark split (cbtMax + testMax = 40) no longer add up
-- to 60 — reset those to 30 + 30; the admin can adjust in Settings.
UPDATE `School`
SET `cbtMax` = 30, `examMax` = 30
WHERE `cbtSetupEnabled` = 1 AND `cbtMax` + `examMax` <> 60;
