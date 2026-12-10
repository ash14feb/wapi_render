-- AlterTable
ALTER TABLE `message_templates` ADD COLUMN `draft_json` TEXT NULL;

-- AlterTable
ALTER TABLE `instagram_accounts` ADD COLUMN `last_comments_seen_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `facebook_pages` ADD COLUMN `last_comments_seen_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `review_invites` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `slug` VARCHAR(191) NOT NULL,
    `google_review_url` TEXT NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `review_invites_slug_key`(`slug`),
    INDEX `review_invites_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `review_feedback` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `review_invite_id` VARCHAR(191) NOT NULL,
    `rating` INTEGER NOT NULL,
    `name` VARCHAR(120) NULL,
    `phone_number` VARCHAR(24) NULL,
    `comment` TEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `review_feedback_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    INDEX `review_feedback_review_invite_id_created_at_idx`(`review_invite_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `api_usage_logs` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `api_key_id` VARCHAR(191) NULL,
    `key_name` VARCHAR(191) NOT NULL,
    `key_prefix` VARCHAR(64) NOT NULL,
    `method` VARCHAR(10) NOT NULL,
    `path` VARCHAR(191) NOT NULL,
    `status_code` INTEGER NOT NULL,
    `duration_ms` INTEGER NOT NULL,
    `ip` VARCHAR(64) NULL,
    `user_agent` VARCHAR(512) NULL,
    `recipient_masked` VARCHAR(32) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `api_usage_logs_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    INDEX `api_usage_logs_api_key_id_created_at_idx`(`api_key_id`, `created_at`),
    INDEX `api_usage_logs_tenant_id_status_code_idx`(`tenant_id`, `status_code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `review_invites` ADD CONSTRAINT `review_invites_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `review_feedback` ADD CONSTRAINT `review_feedback_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `review_feedback` ADD CONSTRAINT `review_feedback_review_invite_id_fkey` FOREIGN KEY (`review_invite_id`) REFERENCES `review_invites`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `api_usage_logs` ADD CONSTRAINT `api_usage_logs_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `api_usage_logs` ADD CONSTRAINT `api_usage_logs_api_key_id_fkey` FOREIGN KEY (`api_key_id`) REFERENCES `api_keys`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
