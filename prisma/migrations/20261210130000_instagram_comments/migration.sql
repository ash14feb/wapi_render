-- Instagram comments webhook feed (separate from DM conversations).

-- CreateTable
CREATE TABLE `instagram_comments` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `instagram_account_id` VARCHAR(191) NOT NULL,
    `ig_comment_id` VARCHAR(191) NOT NULL,
    `media_id` VARCHAR(191) NULL,
    `media_product_type` VARCHAR(191) NULL,
    `parent_id` VARCHAR(191) NULL,
    `from_ig_user_id` VARCHAR(191) NULL,
    `from_username` VARCHAR(191) NULL,
    `text` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `commented_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `instagram_comments_tenant_id_ig_comment_id_key`(`tenant_id`, `ig_comment_id`),
    INDEX `instagram_comments_tenant_id_commented_at_idx`(`tenant_id`, `commented_at`),
    INDEX `instagram_comments_tenant_id_media_id_idx`(`tenant_id`, `media_id`),
    INDEX `instagram_comments_instagram_account_id_media_id_idx`(`instagram_account_id`, `media_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `instagram_comments` ADD CONSTRAINT `instagram_comments_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instagram_comments` ADD CONSTRAINT `instagram_comments_instagram_account_id_fkey` FOREIGN KEY (`instagram_account_id`) REFERENCES `instagram_accounts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
