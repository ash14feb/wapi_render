import { z } from "zod";

const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex color like #19b89a");

export const websiteChannelCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  agentName: z.string().trim().max(80).nullable().optional(),
  allowedOrigins: z.string().trim().min(1).max(4000),
  welcomeMessage: z.string().max(2000).nullable().optional(),
  primaryColor: colorSchema.optional(),
  enabled: z.boolean().optional(),
});

export const websiteChannelUpdateSchema = websiteChannelCreateSchema.partial();

export const visitorIdSchema = z
  .string()
  .trim()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, "visitorId must be alphanumeric");

export const widgetSessionSchema = z.object({
  visitorId: visitorIdSchema,
  pageUrl: z.string().max(2048).optional(),
});

export const widgetSendSchema = widgetSessionSchema.extend({
  text: z.string().trim().min(1).max(2000),
});

export const websiteAgentReplySchema = z.object({
  text: z.string().trim().min(1).max(2000),
});
