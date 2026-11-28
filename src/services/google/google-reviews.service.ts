import { prisma } from "../../config/prisma";
import {
  GoogleApiError,
  listReviews as fetchReviews,
  replyToReview as sendReply,
  type GoogleReview,
} from "./google.client";
import { accessTokenForTenant } from "./google.service";

const STAR_RATINGS: Record<string, number> = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const MAX_PAGES = 10;

function parseDate(value?: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function reviewFields(tenantId: string, locationName: string, review: GoogleReview) {
  return {
    tenantId,
    locationName,
    reviewId: review.reviewId,
    rating: STAR_RATINGS[review.starRating ?? ""] ?? 0,
    comment: review.comment ?? null,
    reviewerName: review.reviewer?.displayName ?? null,
    reviewerPhotoUrl: review.reviewer?.profilePhotoUrl ?? null,
    reviewCreateTime: parseDate(review.createTime) ?? new Date(),
    reviewUpdateTime: parseDate(review.updateTime),
    replyComment: review.reviewReply?.comment ?? null,
    replyUpdatedAt: parseDate(review.reviewReply?.updateTime),
  };
}

/** Pulls reviews for one location (or all active ones) and upserts them locally. */
export async function syncReviews(
  tenantId: string,
  locationName?: string,
): Promise<{ locations: number; reviews: number }> {
  const locations = await prisma.googleBusinessLocation.findMany({
    where: { tenantId, status: "ACTIVE", ...(locationName ? { locationName } : {}) },
  });
  if (locations.length === 0) {
    throw new GoogleApiError("No connected locations to sync", 400, "GOOGLE_NO_LOCATIONS");
  }

  const accessToken = await accessTokenForTenant(tenantId);
  const now = new Date();
  let count = 0;

  for (const loc of locations) {
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await fetchReviews(accessToken, loc.locationName, pageToken);
      for (const review of res.reviews ?? []) {
        const fields = reviewFields(tenantId, loc.locationName, review);
        await prisma.googleReview.upsert({
          where: {
            tenantId_locationName_reviewId: {
              tenantId,
              locationName: loc.locationName,
              reviewId: review.reviewId,
            },
          },
          update: { ...fields, syncedAt: now },
          create: { ...fields, syncedAt: now },
        });
        count++;
      }
      pageToken = res.nextPageToken;
      if (!pageToken) break;
    }
  }

  return { locations: locations.length, reviews: count };
}

export interface ReviewQuery {
  locationName?: string;
  rating?: number;
  limit?: number;
  offset?: number;
}

export async function listCachedReviews(tenantId: string, query: ReviewQuery = {}) {
  const where = {
    tenantId,
    ...(query.locationName ? { locationName: query.locationName } : {}),
    ...(query.rating ? { rating: query.rating } : {}),
  };
  const take = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const skip = Math.max(query.offset ?? 0, 0);
  const [reviews, total] = await Promise.all([
    prisma.googleReview.findMany({ where, orderBy: { reviewCreateTime: "desc" }, take, skip }),
    prisma.googleReview.count({ where }),
  ]);
  return { reviews, total };
}

export async function replyToReview(
  tenantId: string,
  locationName: string,
  reviewId: string,
  comment: string,
): Promise<{ replyComment: string; replyUpdatedAt: Date }> {
  const location = await prisma.googleBusinessLocation.findFirst({
    where: { tenantId, locationName, status: "ACTIVE" },
    select: { id: true },
  });
  if (!location) {
    throw new GoogleApiError("Location not found for this tenant", 404, "GOOGLE_LOCATION_NOT_FOUND");
  }

  const accessToken = await accessTokenForTenant(tenantId);
  const reply = await sendReply(accessToken, locationName, reviewId, comment);
  const replyUpdatedAt = parseDate(reply.updateTime) ?? new Date();

  await prisma.googleReview.updateMany({
    where: { tenantId, locationName, reviewId },
    data: { replyComment: comment, replyUpdatedAt },
  });

  return { replyComment: comment, replyUpdatedAt };
}
