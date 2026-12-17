-- CBT setup per school. When enabled, the 40-mark test (CA) is made up of the
-- student's CBT score (scaled to cbtMax) plus another test score (out of
-- testMax). cbtMax + testMax should equal 40.
ALTER TABLE `School`
  ADD COLUMN `cbtSetupEnabled` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `cbtMax` INT NOT NULL DEFAULT 20,
  ADD COLUMN `testMax` INT NOT NULL DEFAULT 20;
