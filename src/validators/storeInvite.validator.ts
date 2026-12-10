import { z } from "zod";

export const createStoreInviteSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    welcomeMessage: z.string().trim().max(2000).optional(),
    sendTemplate: z.boolean().optional().default(false),
    templateName: z.string().trim().min(1).max(512).optional(),
    templateLanguage: z.string().trim().min(1).max(32).optional(),
  })
  .refine(
    (v) => !v.sendTemplate || Boolean(v.templateName && v.templateLanguage),
    { message: "Select a WhatsApp template when invite sending is enabled", path: ["templateName"] },
  );

export type CreateStoreInviteInput = z.infer<typeof createStoreInviteSchema>;

export const inviteContactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z
    .string()
    .trim()
    .min(8)
    .max(24)
    .regex(/^[+()\-\s\d]+$/, "Phone can only contain digits, spaces, +, - and parentheses"),
});

export type InviteContactInput = z.infer<typeof inviteContactSchema>;
