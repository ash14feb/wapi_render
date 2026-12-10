-- Cached post metadata for the Instagram comments inbox.

-- CreateTable
CREATE TABLE `instagram_media` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `media_id` VARCHAR(191) NOT NULL,
    `caption` TEXT NULL,
    `media_type` VARCHAR(191) NULL,
    `media_product_type` VARCHAR(191) NULL,
    `media_url` TEXT NULL,
    `thumbnail_url` TEXT NULL,
    `permalink` TEXT NULL,
    `fetched_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `instagram_media_tenant_id_media_id_key`(`tenant_id`, `media_id`),
    INDEX `instagram_media_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `instagram_media` ADD CONSTRAINT `instagram_media_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
