import { Router } from "express";
import { authenticate } from "../middleware/auth";
import { publicInviteRateLimiter } from "../middleware/publicRateLimit";
import {
  createReviewInviteHandler,
  deleteReviewInviteHandler,
  listReviewFeedbackHandler,
  listReviewInvitesHandler,
  publicReviewHandler,
  submitReviewFeedbackHandler,
} from "../controllers/review.controller";

export const reviewRouter = Router();

reviewRouter.get("/review-invites", authenticate, listReviewInvitesHandler);
reviewRouter.post("/review-invites", authenticate, createReviewInviteHandler);
reviewRouter.delete("/review-invites/:id", authenticate, deleteReviewInviteHandler);
reviewRouter.get("/review-invites/:id/feedback", authenticate, listReviewFeedbackHandler);

// Public: scanned review QR page (no auth, IP rate limited).
reviewRouter.get("/public/reviews/:slug", publicInviteRateLimiter, publicReviewHandler);
reviewRouter.post(
  "/public/reviews/:slug/feedback",
  publicInviteRateLimiter,
  submitReviewFeedbackHandler,
);
