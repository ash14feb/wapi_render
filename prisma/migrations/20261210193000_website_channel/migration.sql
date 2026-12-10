-- CreateTable
CREATE TABLE `website_channels` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `site_key` VARCHAR(191) NOT NULL,
    `allowed_origins` TEXT NOT NULL,
    `welcome_message` TEXT NULL,
    `primary_color` VARCHAR(16) NOT NULL DEFAULT '#19b89a',
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `website_channels_site_key_key`(`site_key`),
    INDEX `website_channels_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `website_conversations` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `channel_id` VARCHAR(191) NOT NULL,
    `visitor_id` VARCHAR(191) NOT NULL,
    `page_url` TEXT NULL,
    `user_agent` TEXT NULL,
    `last_message_text` TEXT NULL,
    `last_message_at` DATETIME(3) NULL,
    `unread_count` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(191) NOT NULL DEFAULT 'OPEN',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `website_conversations_channel_id_visitor_id_key`(`channel_id`, `visitor_id`),
    INDEX `website_conversations_tenant_id_last_message_at_idx`(`tenant_id`, `last_message_at`),
    INDEX `website_conversations_tenant_id_status_idx`(`tenant_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `website_messages` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `conversation_id` VARCHAR(191) NOT NULL,
    `direction` VARCHAR(191) NOT NULL,
    `message_type` VARCHAR(191) NOT NULL DEFAULT 'TEXT',
    `text_content` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'DELIVERED',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `website_messages_conversation_id_created_at_idx`(`conversation_id`, `created_at`),
    INDEX `website_messages_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable
ALTER TABLE `ai_settings` ADD COLUMN `website_enabled` BOOLEAN NOT NULL DEFAULT false;

-- AddForeignKey
ALTER TABLE `website_channels` ADD CONSTRAINT `website_channels_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `website_conversations` ADD CONSTRAINT `website_conversations_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `website_conversations` ADD CONSTRAINT `website_conversations_channel_id_fkey` FOREIGN KEY (`channel_id`) REFERENCES `website_channels`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `website_messages` ADD CONSTRAINT `website_messages_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `website_messages` ADD CONSTRAINT `website_messages_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `website_conversations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
