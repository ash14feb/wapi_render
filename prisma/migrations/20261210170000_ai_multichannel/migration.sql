-- AlterTable
ALTER TABLE `ai_settings`
    ADD COLUMN `whatsapp_enabled` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `instagram_enabled` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `facebook_enabled` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: AI state becomes channel-aware. Instagram/Facebook conversation
-- ids live in different tables, so the WhatsApp FK has to go.
ALTER TABLE `ai_conversation_states`
    DROP FOREIGN KEY `ai_conversation_states_conversation_id_fkey`;

ALTER TABLE `ai_conversation_states`
    DROP INDEX `ai_conversation_states_conversation_id_key`;

ALTER TABLE `ai_conversation_states`
    ADD COLUMN `channel` VARCHAR(191) NOT NULL DEFAULT 'WHATSAPP';

-- CreateIndex
CREATE UNIQUE INDEX `ai_conversation_states_channel_conversation_id_key` ON `ai_conversation_states`(`channel`, `conversation_id`);

-- AlterTable
ALTER TABLE `ai_response_logs`
    ADD COLUMN `channel` VARCHAR(191) NOT NULL DEFAULT 'WHATSAPP';
