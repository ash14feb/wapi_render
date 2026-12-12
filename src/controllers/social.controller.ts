import type { Request, Response } from "express";
import multer from "multer";
import { MetaApiError } from "../services/meta/meta-client";
import {
  LOGO_MAX_BYTES,
  buildUploadAuth,
  getBrandLogo,
  isAllowedSocialMime,
  listSocialGallery,
  uploadBrandLogo,
} from "../services/social/imagekit.service";
import { SocialServiceError } from "../services/social/social.errors";
import { createPosts, listPosts, listTargets } from "../services/social/social.service";
import { createSocialPostSchema } from "../validators/social.validator";
import { sendError, sendSuccess } from "../utils/response";

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LOGO_MAX_BYTES, files: 1 },
});

function tenantId(req: Request): string | null {
  return req.auth?.tenantId ?? null;
}

function hasImageSignature(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === "image/jpeg" || mimeType === "image/jpg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === "image/png") {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    return buffer.length >= png.length && buffer.subarray(0, png.length).equals(png);
  }
  if (mimeType === "image/webp") {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

function fail(res: Response, err: unknown): void {
  if (err instanceof SocialServiceError) {
    sendError(res, err.code, err.message, err.status, err.details);
    return;
  }
  if (err instanceof MetaApiError) {
    sendError(res, "META_API_ERROR", err.message, err.status);
    return;
  }
  sendError(res, "SOCIAL_ERROR", err instanceof Error ? err.message : "Social publishing failed", 500);
}

export async function socialTargetsHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    sendSuccess(res, await listTargets(tid));
  } catch (err) {
    fail(res, err);
  }
}

export function socialMediaAuthHandler(req: Request, res: Response): void {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    sendSuccess(res, buildUploadAuth(tid));
  } catch (err) {
    fail(res, err);
  }
}

export async function socialCreatePostHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  const parsed = createSocialPostSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await createPosts(tid, parsed.data), 201);
  } catch (err) {
    fail(res, err);
  }
}

export async function socialListPostsHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : 50;
  const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
  const platform = typeof req.query.platform === "string" ? req.query.platform : undefined;
  const batchId = typeof req.query.batchId === "string" ? req.query.batchId : undefined;
  try {
    sendSuccess(res, { items: await listPosts(tid, { limit, platform, batchId }) });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/social/gallery?skip=0&limit=24 — tenant's uploaded + AI images, newest first. */
export async function socialGalleryHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  const rawSkip = typeof req.query.skip === "string" ? Number(req.query.skip) : 0;
  const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
  const skip = Number.isFinite(rawSkip) ? Math.max(0, Math.floor(rawSkip)) : 0;
  const limit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : undefined;
  try {
    sendSuccess(res, await listSocialGallery(tid, { skip, limit }));
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/social/branding — the newest logo uploaded for this tenant. */
export async function socialBrandingHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    sendSuccess(res, { logo: await getBrandLogo(tid) });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/social/branding/logo — multipart field `file`, max 2 MB. */
export function socialBrandLogoUploadHandler(req: Request, res: Response): void {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  logoUpload.single("file")(req, res, (err: unknown) => {
    void (async () => {
      if (err) {
        if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
          sendError(res, "UPLOAD_ERROR", "Logo is too large — the limit is 2 MB", 400);
          return;
        }
        sendError(res, "UPLOAD_ERROR", err instanceof Error ? err.message : "Logo upload failed", 400);
        return;
      }
      const file = req.file;
      if (!file) {
        sendError(res, "FILE_REQUIRED", "Attach a logo image in the `file` field", 400);
        return;
      }
      const mimeType = (file.mimetype ?? "").toLowerCase();
      if (!isAllowedSocialMime("IMAGE", mimeType) || !hasImageSignature(file.buffer, mimeType)) {
        sendError(res, "LOGO_INVALID", "Use a JPEG, PNG or WebP logo", 400);
        return;
      }
      try {
        const logo = await uploadBrandLogo({ tenantId: tid, data: file.buffer, mimeType });
        sendSuccess(res, { logo }, 201);
      } catch (uploadErr) {
        fail(res, uploadErr);
      }
    })();
  });
}
