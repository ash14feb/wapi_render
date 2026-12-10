import { z } from "zod";

export const createReviewInviteSchema = z.object({
  name: z.string().trim().min(1).max(120),
  googleReviewUrl: z
    .string()
    .trim()
    .max(2000)
    .url("Enter a valid URL")
    .refine((value) => value.startsWith("https://"), "Google review URL must start with https://"),
});

export type CreateReviewInviteInput = z.infer<typeof createReviewInviteSchema>;

export const reviewFeedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  name: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(24).optional(),
  comment: z.string().trim().max(2000).optional(),
});

export type ReviewFeedbackInput = z.infer<typeof reviewFeedbackSchema>;
