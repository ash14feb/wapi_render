import { z } from "zod";
import { isAllowedSocialMime } from "../services/social/imagekit.service";

const httpUrl = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
    message: "URL must use http(s)",
  });

const socialTargetSchema = z.object({
  platform: z.enum(["INSTAGRAM", "FACEBOOK"]),
  targetId: z.string().trim().min(1).max(191),
});

const socialMediaSchema = z.object({
  url: httpUrl,
  fileId: z.string().trim().max(191).optional(),
  kind: z.enum(["IMAGE", "VIDEO"]),
  mimeType: z.string().trim().max(100).optional(),
  size: z.number().int().nonnegative().max(200 * 1024 * 1024).optional(),
  thumbnailUrl: httpUrl.optional(),
});

export const createSocialPostSchema = z
  .object({
    caption: z.string().trim().max(2200).optional(),
    linkUrl: httpUrl.optional().or(z.literal("")),
    media: socialMediaSchema.optional(),
    targets: z.array(socialTargetSchema).min(1).max(10),
    scheduledAt: z.string().trim().datetime({ offset: true }).optional(),
  })
  .superRefine((value, ctx) => {
    const platforms = new Set(value.targets.map((target) => target.platform));
    const hasInstagram = platforms.has("INSTAGRAM");

    if (value.scheduledAt) {
      const when = new Date(value.scheduledAt).getTime();
      const now = Date.now();
      if (!Number.isFinite(when) || when < now + 60_000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scheduledAt"],
          message: "Schedule at least a minute in the future",
        });
      } else if (when > now + 366 * 24 * 60 * 60 * 1000) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["scheduledAt"],
          message: "Schedule within the next year",
        });
      }
    }

    if (hasInstagram && !value.media) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["media"],
        message: "Instagram requires an image or video",
      });
    }

    if (value.media?.mimeType && !isAllowedSocialMime(value.media.kind, value.media.mimeType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["media", "mimeType"],
        message: "Unsupported media type — use JPEG/PNG/WebP images or MP4 video",
      });
    }

    if (platforms.has("FACEBOOK") && !value.caption && !value.linkUrl && !value.media) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["caption"],
        message: "Facebook needs a caption, a link, or media",
      });
    }
  })
  .transform((value) => ({
    ...value,
    caption: value.caption || undefined,
    linkUrl: value.linkUrl || undefined,
  }));

export type CreateSocialPostInput = z.infer<typeof createSocialPostSchema>;
