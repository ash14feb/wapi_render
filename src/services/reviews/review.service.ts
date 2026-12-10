import { prisma } from "../../config/prisma";
import { primaryFrontendUrl } from "../../config/env";
import { qrFor, slugify } from "../store-invites/store-invite.service";
import type { CreateReviewInviteInput, ReviewFeedbackInput } from "../../validators/review.validator";

export class ReviewServiceError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "ReviewServiceError";
    this.code = code;
    this.status = status;
  }
}

export interface ReviewInviteView {
  id: string;
  name: string;
  slug: string;
  googleReviewUrl: string;
  status: string;
  createdAt: Date;
  publicUrl: string;
  qrDataUrl: string;
  feedbackCount: number;
  lowRatingCount: number;
}

export interface ReviewFeedbackView {
  id: string;
  rating: number;
  name: string | null;
  phoneNumber: string | null;
  comment: string | null;
  createdAt: Date;
}

export function reviewPublicUrl(slug: string): string {
  return `${primaryFrontendUrl()}/review/${slug}`;
}

type InviteRow = {
  id: string;
  name: string;
  slug: string;
  googleReviewUrl: string;
  status: string;
  createdAt: Date;
  _count?: { feedback: number };
};

async function toView(row: InviteRow): Promise<ReviewInviteView> {
  const publicUrl = reviewPublicUrl(row.slug);
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    googleReviewUrl: row.googleReviewUrl,
    status: row.status,
    createdAt: row.createdAt,
    publicUrl,
    qrDataUrl: await qrFor(publicUrl),
    feedbackCount: row._count?.feedback ?? 0,
    lowRatingCount: row._count?.feedback ?? 0,
  };
}

export async function listReviewInvites(tenantId: string): Promise<ReviewInviteView[]> {
  const rows = await prisma.reviewInvite.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { feedback: true } } },
  });
  return Promise.all(rows.map(toView));
}

export async function createReviewInvite(
  tenantId: string,
  input: CreateReviewInviteInput,
): Promise<ReviewInviteView> {
  let slug = slugify(input.name, "review");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const clash = await prisma.reviewInvite.findUnique({ where: { slug }, select: { id: true } });
    if (!clash) break;
    slug = slugify(input.name, "review");
  }
  const row = await prisma.reviewInvite.create({
    data: { tenantId, name: input.name, slug, googleReviewUrl: input.googleReviewUrl },
    include: { _count: { select: { feedback: true } } },
  });
  return toView(row);
}

export async function deleteReviewInvite(tenantId: string, id: string): Promise<void> {
  const removed = await prisma.reviewInvite.deleteMany({ where: { id, tenantId } });
  if (removed.count === 0) {
    throw new ReviewServiceError("REVIEW_INVITE_NOT_FOUND", "Review invite not found", 404);
  }
}

export async function listReviewFeedback(
  tenantId: string,
  inviteId: string,
): Promise<ReviewFeedbackView[]> {
  const invite = await prisma.reviewInvite.findFirst({
    where: { id: inviteId, tenantId },
    select: { id: true },
  });
  if (!invite) {
    throw new ReviewServiceError("REVIEW_INVITE_NOT_FOUND", "Review invite not found", 404);
  }
  const rows = await prisma.reviewFeedback.findMany({
    where: { tenantId, reviewInviteId: inviteId },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  return rows.map((row) => ({
    id: row.id,
    rating: row.rating,
    name: row.name,
    phoneNumber: row.phoneNumber,
    comment: row.comment,
    createdAt: row.createdAt,
  }));
}

export async function getPublicReview(slug: string) {
  const invite = await prisma.reviewInvite.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { name: true, googleReviewUrl: true, tenant: { select: { name: true } } },
  });
  if (!invite) {
    throw new ReviewServiceError("REVIEW_INVITE_NOT_FOUND", "This review link is not active", 404);
  }
  return {
    name: invite.name,
    businessName: invite.tenant.name,
    googleReviewUrl: invite.googleReviewUrl,
  };
}

/**
 * Ratings 4-5 are routed to Google and never stored; 1-3 are kept as private
 * feedback for the business.
 */
export async function submitReviewFeedback(
  slug: string,
  input: ReviewFeedbackInput,
): Promise<{ redirect: boolean; googleReviewUrl: string | null; stored: boolean }> {
  const invite = await prisma.reviewInvite.findFirst({
    where: { slug, status: "ACTIVE" },
    select: { id: true, tenantId: true, googleReviewUrl: true },
  });
  if (!invite) {
    throw new ReviewServiceError("REVIEW_INVITE_NOT_FOUND", "This review link is not active", 404);
  }
  if (input.rating >= 4) {
    return { redirect: true, googleReviewUrl: invite.googleReviewUrl, stored: false };
  }
  const name = input.name?.trim() || null;
  const phoneNumber = input.phone?.trim() || null;
  const comment = input.comment?.trim() || null;
  if (!comment && !name && !phoneNumber) {
    throw new ReviewServiceError(
      "REVIEW_FEEDBACK_EMPTY",
      "Add a short comment (or your name/phone) so the business can follow up",
      422,
    );
  }
  await prisma.reviewFeedback.create({
    data: {
      tenantId: invite.tenantId,
      reviewInviteId: invite.id,
      rating: input.rating,
      name,
      phoneNumber,
      comment,
    },
  });
  return { redirect: false, googleReviewUrl: null, stored: true };
}
