import { z } from "zod";
import { componentSchema } from "./whatsapp.validator";

const phoneSchema = z
  .string()
  .regex(/^\+?[1-9]\d{7,14}$/, "Recipient phone must be E.164 format");

/**
 * Attachment for a template whose header is IMAGE / VIDEO / DOCUMENT.
 * `link` is any public HTTPS URL Meta can fetch; `id` is a media ID returned
 * by POST /api/public/v1/media.
 */
export const headerMediaSchema = z
  .object({
    type: z.enum(["image", "video", "document"]),
    link: z.string().url().max(2048).optional(),
    id: z.string().min(1).max(256).optional(),
    filename: z.string().min(1).max(255).optional(),
  })
  .refine((v) => Boolean(v.link ?? v.id), { message: "headerMedia needs link or id" });

/**
 * Simplified contract for tenants: `variables` and `headerMedia` are mapped to
 * Meta components server-side. Raw `components` is still accepted for full
 * control (buttons, per-parameter overrides).
 */
export const publicSendTemplateSchema = z.object({
  to: phoneSchema,
  templateName: z.string().min(1).max(512),
  language: z.string().min(2).max(10).default("en"),
  phoneNumberId: z.string().min(1).max(64).optional(),
  variables: z.array(z.string().max(1024)).max(20).optional(),
  headerMedia: headerMediaSchema.optional(),
  components: z.array(componentSchema).max(10).optional(),
});

export type PublicSendTemplateInput = z.infer<typeof publicSendTemplateSchema>;