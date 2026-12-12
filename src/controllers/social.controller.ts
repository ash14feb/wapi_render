import type { Request, Response } from "express";
import { MetaApiError } from "../services/meta/meta-client";
import { buildUploadAuth } from "../services/social/imagekit.service";
import { SocialServiceError } from "../services/social/social.errors";
import { createPosts, listPosts, listTargets } from "../services/social/social.service";
import { createSocialPostSchema } from "../validators/social.validator";
import { sendError, sendSuccess } from "../utils/response";

function tenantId(req: Request): string | null {
  return req.auth?.tenantId ?? null;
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
