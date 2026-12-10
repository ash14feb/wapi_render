-- Human-facing agent name displayed in the website chat widget header.
ALTER TABLE `website_channels`
  ADD COLUMN `agent_name` VARCHAR(80) NULL AFTER `name`;
