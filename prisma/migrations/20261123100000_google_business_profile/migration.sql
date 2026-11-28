-- CreateTable
CREATE TABLE `google_business_connections` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `google_email` VARCHAR(191) NULL,
    `encrypted_refresh_token` TEXT NOT NULL,
    `scopes` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `last_synced_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `google_business_connections_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `google_business_locations` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `account_name` VARCHAR(191) NOT NULL,
    `location_name` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `address_json` TEXT NULL,
    `phone` VARCHAR(191) NULL,
    `website_uri` TEXT NULL,
    `place_id` VARCHAR(191) NULL,
    `maps_uri` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `last_synced_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `google_business_locations_tenant_id_account_name_idx`(`tenant_id`, `account_name`),
    UNIQUE INDEX `google_business_locations_tenant_id_location_name_key`(`tenant_id`, `location_name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `google_reviews` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `location_name` VARCHAR(191) NOT NULL,
    `review_id` VARCHAR(191) NOT NULL,
    `rating` INTEGER NOT NULL,
    `comment` TEXT NULL,
    `reviewer_name` VARCHAR(191) NULL,
    `reviewer_photo_url` TEXT NULL,
    `review_create_time` DATETIME(3) NOT NULL,
    `review_update_time` DATETIME(3) NULL,
    `reply_comment` TEXT NULL,
    `reply_updated_at` DATETIME(3) NULL,
    `synced_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `google_reviews_tenant_id_location_name_idx`(`tenant_id`, `location_name`),
    INDEX `google_reviews_tenant_id_rating_idx`(`tenant_id`, `rating`),
    UNIQUE INDEX `google_reviews_tenant_id_location_name_review_id_key`(`tenant_id`, `location_name`, `review_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `google_business_connections` ADD CONSTRAINT `google_business_connections_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `google_business_locations` ADD CONSTRAINT `google_business_locations_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `google_reviews` ADD CONSTRAINT `google_reviews_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
