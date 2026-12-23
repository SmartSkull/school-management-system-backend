-- Smart Campus Student Hub foundation: independent student identity tables.
-- These tables are isolated from the school-portal User/Student tables.

CREATE TABLE `StudentHubUser` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `email` VARCHAR(255) NOT NULL,
  `passwordHash` VARCHAR(255) NOT NULL,
  `status` ENUM('PENDING', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'PENDING',
  `emailVerifiedAt` DATETIME(3) NULL,
  `lastLoginAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `StudentHubUser_email_key` (`email`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StudentHubProfile` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `userId` BIGINT NOT NULL,
  `firstName` VARCHAR(100) NOT NULL,
  `lastName` VARCHAR(100) NOT NULL,
  `schoolName` VARCHAR(160) NULL,
  `classLevel` VARCHAR(20) NULL,
  `state` VARCHAR(100) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `StudentHubProfile_userId_key` (`userId`),
  CONSTRAINT `StudentHubProfile_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `StudentHubUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StudentHubSession` (
  `id` VARCHAR(36) NOT NULL,
  `userId` BIGINT NOT NULL,
  `refreshTokenHash` VARCHAR(128) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `revokedAt` DATETIME(3) NULL,
  `userAgent` VARCHAR(255) NULL,
  `ipAddress` VARCHAR(64) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `StudentHubSession_userId_idx` (`userId`),
  INDEX `StudentHubSession_expiresAt_idx` (`expiresAt`),
  CONSTRAINT `StudentHubSession_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `StudentHubUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StudentHubActionToken` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `userId` BIGINT NOT NULL,
  `kind` ENUM('EMAIL_VERIFY', 'PASSWORD_RESET') NOT NULL,
  `codeHash` VARCHAR(128) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `usedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `StudentHubActionToken_userId_kind_idx` (`userId`, `kind`),
  CONSTRAINT `StudentHubActionToken_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `StudentHubUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
