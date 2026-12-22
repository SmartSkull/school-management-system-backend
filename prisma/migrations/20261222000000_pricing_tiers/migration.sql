-- Three pricing packages for the public landing page, editable from the superadmin.
CREATE TABLE `PricingTier` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `key` VARCHAR(40) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `description` TEXT NULL,
  `price` INTEGER NULL,
  `period` VARCHAR(40) NULL,
  `popular` BOOLEAN NOT NULL DEFAULT false,
  `sortOrder` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `PricingTier_key_key` (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PricingFeature` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(160) NOT NULL,
  `sortOrder` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `PricingFeature_name_key` (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PricingTierFeature` (
  `tierId` BIGINT NOT NULL,
  `featureId` BIGINT NOT NULL,
  PRIMARY KEY (`tierId`, `featureId`),
  INDEX `PricingTierFeature_featureId_idx` (`featureId`),
  CONSTRAINT `PricingTierFeature_tierId_fkey` FOREIGN KEY (`tierId`) REFERENCES `PricingTier`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `PricingTierFeature_featureId_fkey` FOREIGN KEY (`featureId`) REFERENCES `PricingFeature`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `PricingTier` (`key`, `name`, `description`, `price`, `period`, `popular`, `sortOrder`, `createdAt`, `updatedAt`) VALUES
('starter', 'Starter', 'For smaller schools getting their everyday operations online.', NULL, 'per term', false, 1, NOW(3), NOW(3)),
('professional', 'Professional', 'For growing nursery, primary and secondary schools.', NULL, 'per term', true, 2, NOW(3), NOW(3)),
('enterprise', 'Enterprise', 'For larger schools with more complex requirements.', NULL, 'per term', false, 3, NOW(3), NOW(3));

INSERT INTO `PricingFeature` (`name`, `sortOrder`, `createdAt`) VALUES
('Academic management', 1, NOW(3)),
('CBT exams', 2, NOW(3)),
('Online fee payments', 3, NOW(3)),
('Staff & payroll', 4, NOW(3)),
('Library system', 5, NOW(3)),
('Finance reports', 6, NOW(3)),
('Smart transport', 7, NOW(3)),
('Live GPS tracking', 8, NOW(3)),
('Hostel management', 9, NOW(3)),
('Multi-campus management', 10, NOW(3)),
('Custom integrations & API', 11, NOW(3)),
('Priority onboarding & training', 12, NOW(3));

-- Starter: core academics + payments
INSERT INTO `PricingTierFeature` (`tierId`, `featureId`)
SELECT t.id, f.id FROM `PricingTier` t, `PricingFeature` f
WHERE t.`key` = 'starter'
  AND f.name IN ('Academic management', 'CBT exams', 'Online fee payments');

-- Professional: Starter + staff, library, finance, transport
INSERT INTO `PricingTierFeature` (`tierId`, `featureId`)
SELECT t.id, f.id FROM `PricingTier` t, `PricingFeature` f
WHERE t.`key` = 'professional'
  AND f.name IN (
    'Academic management', 'CBT exams', 'Online fee payments',
    'Staff & payroll', 'Library system', 'Finance reports', 'Smart transport'
  );

-- Enterprise: everything
INSERT INTO `PricingTierFeature` (`tierId`, `featureId`)
SELECT t.id, f.id FROM `PricingTier` t, `PricingFeature` f
WHERE t.`key` = 'enterprise';
