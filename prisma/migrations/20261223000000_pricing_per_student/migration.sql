-- Pricing is charged per student by default ("student"); can be switched to per school.
ALTER TABLE `PricingTier`
  ADD COLUMN `priceUnit` VARCHAR(30) NOT NULL DEFAULT 'student' AFTER `price`;
