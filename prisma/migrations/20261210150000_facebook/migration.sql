-- Facebook Pages integration (Messenger DMs + feed comments).

-- CreateTable
CREATE TABLE `facebook_connections` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `encrypted_access_token` TEXT NOT NULL,
    `token_expires_at` DATETIME(3) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `facebook_connections_tenant_id_key`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `facebook_pages` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `connection_id` VARCHAR(191) NOT NULL,
    `page_id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NULL,
    `category` VARCHAR(191) NULL,
    `link` TEXT NULL,
    `picture_url` TEXT NULL,
    `encrypted_page_token` TEXT NOT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `subscribed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `facebook_pages_page_id_key`(`page_id`),
    INDEX `facebook_pages_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `facebook_conversations` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `facebook_page_id` VARCHAR(191) NOT NULL,
    `psid` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NULL,
    `first_name` VARCHAR(191) NULL,
    `last_name` VARCHAR(191) NULL,
    `profile_pic_url` TEXT NULL,
    `last_message_text` TEXT NULL,
    `last_message_at` DATETIME(3) NULL,
    `unread_count` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(191) NOT NULL DEFAULT 'OPEN',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `facebook_conversations_facebook_page_id_psid_key`(`facebook_page_id`, `psid`),
    INDEX `facebook_conversations_tenant_id_last_message_at_idx`(`tenant_id`, `last_message_at`),
    INDEX `facebook_conversations_tenant_id_status_idx`(`tenant_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `facebook_messages` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `conversation_id` VARCHAR(191) NOT NULL,
    `fb_message_id` VARCHAR(191) NULL,
    `direction` VARCHAR(191) NOT NULL,
    `message_type` VARCHAR(191) NOT NULL DEFAULT 'TEXT',
    `text_content` TEXT NULL,
    `attachments_json` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'DELIVERED',
    `error_message` TEXT NULL,
    `message_timestamp` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `facebook_messages_tenant_id_fb_message_id_key`(`tenant_id`, `fb_message_id`),
    INDEX `facebook_messages_conversation_id_created_at_idx`(`conversation_id`, `created_at`),
    INDEX `facebook_messages_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `facebook_comments` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `facebook_page_id` VARCHAR(191) NOT NULL,
    `fb_comment_id` VARCHAR(191) NOT NULL,
    `post_id` VARCHAR(191) NULL,
    `parent_id` VARCHAR(191) NULL,
    `from_id` VARCHAR(191) NULL,
    `from_name` VARCHAR(191) NULL,
    `text` TEXT NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'ACTIVE',
    `commented_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `facebook_comments_tenant_id_fb_comment_id_key`(`tenant_id`, `fb_comment_id`),
    INDEX `facebook_comments_tenant_id_commented_at_idx`(`tenant_id`, `commented_at`),
    INDEX `facebook_comments_tenant_id_post_id_idx`(`tenant_id`, `post_id`),
    INDEX `facebook_comments_facebook_page_id_post_id_idx`(`facebook_page_id`, `post_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `facebook_posts` (
    `id` VARCHAR(191) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL,
    `post_id` VARCHAR(191) NOT NULL,
    `message` TEXT NULL,
    `permalink_url` TEXT NULL,
    `full_picture` TEXT NULL,
    `post_type` VARCHAR(191) NULL,
    `fetched_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `facebook_posts_tenant_id_post_id_key`(`tenant_id`, `post_id`),
    INDEX `facebook_posts_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `facebook_connections` ADD CONSTRAINT `facebook_connections_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_pages` ADD CONSTRAINT `facebook_pages_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_pages` ADD CONSTRAINT `facebook_pages_connection_id_fkey` FOREIGN KEY (`connection_id`) REFERENCES `facebook_connections`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_conversations` ADD CONSTRAINT `facebook_conversations_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_conversations` ADD CONSTRAINT `facebook_conversations_facebook_page_id_fkey` FOREIGN KEY (`facebook_page_id`) REFERENCES `facebook_pages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_messages` ADD CONSTRAINT `facebook_messages_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_messages` ADD CONSTRAINT `facebook_messages_conversation_id_fkey` FOREIGN KEY (`conversation_id`) REFERENCES `facebook_conversations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_comments` ADD CONSTRAINT `facebook_comments_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_comments` ADD CONSTRAINT `facebook_comments_facebook_page_id_fkey` FOREIGN KEY (`facebook_page_id`) REFERENCES `facebook_pages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facebook_posts` ADD CONSTRAINT `facebook_posts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
