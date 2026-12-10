import type { Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/response";
import {
  ReviewServiceError,
  createReviewInvite,
  deleteReviewInvite,
  getPublicReview,
  listReviewFeedback,
  listReviewInvites,
  submitReviewFeedback,
} from "../services/reviews/review.service";
import { createReviewInviteSchema, reviewFeedbackSchema } from "../validators/review.validator";

function fail(res: Response, err: unknown): void {
  if (err instanceof ReviewServiceError) {
    sendError(res, err.code, err.message, err.status);
    return;
  }
  sendError(res, "REVIEW_ERROR", err instanceof Error ? err.message : "Review request failed", 500);
}

/** GET /api/v1/review-invites (auth) */
export async function listReviewInvitesHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    sendSuccess(res, { invites: await listReviewInvites(req.auth.tenantId) });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/review-invites (auth) */
export async function createReviewInviteHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = createReviewInviteSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await createReviewInvite(req.auth.tenantId, parsed.data), 201);
  } catch (err) {
    fail(res, err);
  }
}

/** DELETE /api/v1/review-invites/:id (auth) */
export async function deleteReviewInviteHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    await deleteReviewInvite(req.auth.tenantId, req.params.id);
    sendSuccess(res, { deleted: true });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/review-invites/:id/feedback (auth) */
export async function listReviewFeedbackHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    sendSuccess(res, { feedback: await listReviewFeedback(req.auth.tenantId, req.params.id) });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/public/reviews/:slug — anonymous rating page data. */
export async function publicReviewHandler(req: Request, res: Response): Promise<void> {
  try {
    sendSuccess(res, await getPublicReview(req.params.slug));
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/public/reviews/:slug/feedback — anonymous rating submit. */
export async function submitReviewFeedbackHandler(req: Request, res: Response): Promise<void> {
  const parsed = reviewFeedbackSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await submitReviewFeedback(req.params.slug, parsed.data), 201);
  } catch (err) {
    fail(res, err);
  }
}
