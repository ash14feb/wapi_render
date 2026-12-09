-- Instagram API with Unified Login: per-tenant connection, shared accounts,
-- and a standalone Instagram DM inbox (independent from WhatsApp tables).

-- CreateTable
CREATE TABLE `instagram_connections` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `business_id` VARCHAR(191) NULL,
    `encrypted_access_token` TEXT NOT NULL,
    `token_expires_at` DATETIME(3) NULL,
    `scopes` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `instagram_connections_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `instagram_accounts` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `connection_id` VARCHAR(191) NOT NULL,
    `ig_user_id` VARCHAR(191) NOT NULL,
    `username` VARCHAR(191) NULL,
    `name` VARCHAR(191) NULL,
    `profile_pic_url` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `subscribed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `instagram_accounts_ig_user_id_key`(`ig_user_id`),
    INDEX `instagram_accounts_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `instagram_conversations` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `instagram_account_id` VARCHAR(191) NOT NULL,
    `ig_user_id` VARCHAR(191) NOT NULL,
    `username` VARCHAR(191) NULL,
    `name` VARCHAR(191) NULL,
    `last_message_text` TEXT NULL,
    `last_message_at` DATETIME(3) NULL,
    `unread_count` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(191) NOT NULL DEFAULT 'OPEN',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `instagram_conversations_tenant_id_last_message_at_idx`(`tenant_id`, `last_message_at`),
    INDEX `instagram_conversations_tenant_id_status_idx`(`tenant_id`, `status`),
    UNIQUE INDEX `instagram_conversations_instagram_account_id_ig_user_id_key`(`instagram_account_id`, `ig_user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `instagram_messages` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `conversation_id` VARCHAR(191) NOT NULL,
    `ig_message_id` VARCHAR(191) NULL,
    `direction` VARCHAR(191) NOT NULL,
    `message_type` VARCHAR(191) NOT NULL DEFAULT 'TEXT',
    `text_content` TEXT NULL,
    `attachments_json` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'DELIVERED',
    `error_message` TEXT NULL,
    `message_timestamp` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `instagram_messages_conversation_id_created_at_idx`(`conversation_id`, `created_at`),
    INDEX `instagram_messages_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    UNIQUE INDEX `instagram_messages_tenant_id_ig_message_id_key`(`tenant_id`, `ig_message_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `instagram_connections` ADD CONSTRAINT `instagram_connections_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instagram_accounts` ADD CONSTRAINT `instagram_accounts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instagram_accounts` ADD CONSTRAINT `instagram_accounts_connection_id_fkey` FOREIGN KEY (`connection_id`) REFERENCES `instagram_connections`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instagram_conversations` ADD CONSTRAINT `instagram_conversations_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instagram_conversations` ADD CONSTRAINT `instagram_conversations_instagram_account_id_fkey` FOREIGN KEY (`instagram_account_id`) REFERENCES `instagram_accounts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instagram_messages` ADD CONSTRAINT `instagram_messages_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `instagram_messages` ADD CONSTRAINT `instagram_messages_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `instagram_conversations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
