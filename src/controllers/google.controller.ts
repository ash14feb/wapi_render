import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config, primaryFrontendUrl } from "../config/env";
import { prisma } from "../config/prisma";
import { sendError, sendSuccess } from "../utils/response";
import { buildGoogleAuthUrl, emailFromIdToken, googleConfigured, googleScopes } from "../utils/google";
import { GoogleApiError, exchangeCode } from "../services/google/google.client";
import { disconnect, getConnection, saveConnection, syncLocations } from "../services/google/google.service";
import { listCachedReviews, replyToReview, syncReviews } from "../services/google/google-reviews.service";
import { addPhoto, listPhotos, removePhoto } from "../services/google/google-media.service";

const stateSecret = () => config.jwtAccessSecret || "dev";

function tenantId(req: Request): string | null {
  return req.auth?.tenantId ?? null;
}

function fail(res: Response, err: unknown): void {
  if (err instanceof GoogleApiError) {
    sendError(res, err.code, err.message, err.status);
    return;
  }
  sendError(res, "GOOGLE_ERROR", err instanceof Error ? err.message : "Google integration error", 500);
}

/** GET /api/v1/integrations/google/status (auth) — connection state for UI. */
export async function googleStatus(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  try {
    const conn = await getConnection(tid);
    const connected = !!conn && conn.status === "ACTIVE";
    let locationCount = 0;
    if (connected) {
      locationCount = await prisma.googleBusinessLocation
        .count({ where: { tenantId: tid, status: "ACTIVE" } })
        .catch(() => 0);
    }
    sendSuccess(res, {
      configured: googleConfigured(),
      connected,
      googleEmail: conn?.googleEmail ?? null,
      scopes: conn?.scopes ? conn.scopes.split(/\s+/).filter(Boolean) : googleScopes(),
      locationCount,
      lastSyncedAt: conn?.lastSyncedAt ?? null,
    });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/integrations/google/connect (auth) → { authUrl } */
export async function googleConnect(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  if (!googleConfigured()) {
    sendError(res, "GOOGLE_NOT_CONFIGURED", "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET", 503);
    return;
  }
  try {
    const state = jwt.sign({ tenantId: tid, userId: req.auth?.userId }, stateSecret(), { expiresIn: "10m" });
    sendSuccess(res, { authUrl: buildGoogleAuthUrl(state) });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/integrations/google/callback?code&state (public, Google redirects here). */
export async function googleCallback(req: Request, res: Response): Promise<void> {
  const q = req.query as Record<string, string | undefined>;
  if (q.error) {
    res.redirect(`${primaryFrontendUrl()}/integrations?google=error&reason=${encodeURIComponent(q.error)}`);
    return;
  }
  if (!q.code || !q.state) { res.status(400).send("Missing code/state"); return; }

  let tenantIdFromState = "";
  try {
    const decoded = jwt.verify(q.state, stateSecret()) as { tenantId?: string };
    if (!decoded.tenantId) throw new Error("Missing tenantId");
    tenantIdFromState = decoded.tenantId;
  } catch {
    res.status(403).send("State expired — reconnect from the app");
    return;
  }

  try {
    const tokens = await exchangeCode(q.code);
    if (!tokens.refresh_token) {
      throw new GoogleApiError(
        "Google did not return a refresh token — remove this app's access at myaccount.google.com/permissions and reconnect",
        502,
        "GOOGLE_NO_REFRESH_TOKEN",
      );
    }
    await saveConnection(tenantIdFromState, {
      googleEmail: emailFromIdToken(tokens.id_token),
      refreshToken: tokens.refresh_token,
      scopes: tokens.scope ?? googleScopes().join(" "),
    });
    // Best effort: pre-populate accounts/locations so the UI has data immediately.
    await syncLocations(tenantIdFromState).catch(() => undefined);
    res.redirect(`${primaryFrontendUrl()}/integrations?google=connected`);
  } catch (err) {
    const reason = err instanceof GoogleApiError ? err.message : "connect_failed";
    res.redirect(`${primaryFrontendUrl()}/integrations?google=error&reason=${encodeURIComponent(reason)}`);
  }
}

/** DELETE /api/v1/integrations/google/disconnect (auth) */
export async function googleDisconnect(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  try {
    await disconnect(tid);
    sendSuccess(res, { disconnected: true });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/integrations/google/sync (auth) — re-pull accounts + locations. */
export async function googleSync(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  try {
    sendSuccess(res, await syncLocations(tid));
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/integrations/google/locations (auth) — cached locations for this tenant. */
export async function googleLocations(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  try {
    const locations = await prisma.googleBusinessLocation.findMany({
      where: { tenantId: tid },
      orderBy: { title: "asc" },
    });
    sendSuccess(res, { locations });
  } catch {
    sendSuccess(res, { locations: [] });
  }
}

const reviewQuerySchema = z.object({
  locationName: z.string().min(1).optional(),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

/** GET /api/v1/integrations/google/reviews (auth) — cached reviews with filters. */
export async function googleReviewsList(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  const parsed = reviewQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid review filters", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await listCachedReviews(tid, parsed.data));
  } catch (err) {
    fail(res, err);
  }
}

const syncReviewsSchema = z.object({ locationName: z.string().min(1).optional() });

/** POST /api/v1/integrations/google/reviews/sync (auth) { locationName? } */
export async function googleReviewsSync(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  const parsed = syncReviewsSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid sync request", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await syncReviews(tid, parsed.data.locationName));
  } catch (err) {
    fail(res, err);
  }
}

const replySchema = z.object({
  locationName: z.string().min(1),
  reviewId: z.string().min(1),
  comment: z.string().trim().min(1).max(4096),
});

/** POST /api/v1/integrations/google/reviews/reply (auth) — posts a review reply to Google. */
export async function googleReply(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  const parsed = replySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "locationName, reviewId and comment are required", 400, parsed.error.flatten());
    return;
  }
  try {
    const { locationName, reviewId, comment } = parsed.data;
    sendSuccess(res, await replyToReview(tid, locationName, reviewId, comment));
  } catch (err) {
    fail(res, err);
  }
}

export const GOOGLE_MEDIA_CATEGORIES = [
  "COVER", "PROFILE", "LOGO", "EXTERIOR", "INTERIOR", "PRODUCT", "AT_WORK",
  "FOOD_AND_DRINK", "MENU", "COMMON_AREA", "ROOMS", "TEAM", "ADDITIONAL",
] as const;

const mediaQuerySchema = z.object({ locationName: z.string().min(1) });

/** GET /api/v1/integrations/google/media?locationName= (auth) — live photo list from Google. */
export async function googleMediaList(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  const parsed = mediaQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "locationName is required", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, { media: await listPhotos(tid, parsed.data.locationName) });
  } catch (err) {
    fail(res, err);
  }
}

const mediaCreateSchema = z.object({
  locationName: z.string().min(1),
  // Google fetches the image itself, so it must be a publicly reachable HTTPS URL.
  sourceUrl: z.string().url().refine((u) => u.startsWith("https://"), "Image URL must use https://"),
  category: z.enum(GOOGLE_MEDIA_CATEGORIES).optional(),
});

/** POST /api/v1/integrations/google/media (auth) { locationName, sourceUrl, category? } */
export async function googleMediaCreate(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  const parsed = mediaCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "locationName and a public https image URL are required", 400, parsed.error.flatten());
    return;
  }
  try {
    const { locationName, sourceUrl, category } = parsed.data;
    sendSuccess(res, { media: await addPhoto(tid, locationName, sourceUrl, category ?? "ADDITIONAL") }, 201);
  } catch (err) {
    fail(res, err);
  }
}

const mediaDeleteSchema = z.object({ locationName: z.string().min(1), mediaName: z.string().min(1) });

/** DELETE /api/v1/integrations/google/media?locationName=&mediaName= (auth) */
export async function googleMediaDelete(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Missing auth", 401); return; }
  const parsed = mediaDeleteSchema.safeParse(req.query);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "locationName and mediaName are required", 400, parsed.error.flatten());
    return;
  }
  try {
    await removePhoto(tid, parsed.data.locationName, parsed.data.mediaName);
    sendSuccess(res, { deleted: true });
  } catch (err) {
    fail(res, err);
  }
}
