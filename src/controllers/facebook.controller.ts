import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config, primaryFrontendUrl } from "../config/env";
import { prisma } from "../config/prisma";
import { parseVerifyQuery, verifyMetaSignature } from "../utils/webhook";
import { sendError, sendSuccess } from "../utils/response";
import { MetaApiError } from "../services/meta/meta-client";
import { handleFacebookInboundAi } from "../services/ai/channelResponder";
import {
  FacebookServiceError,
  connectTenant,
  disconnectTenant,
  facebookConfigured,
  facebookLoginUrl,
  getConnection,
  getThread,
  listComments,
  listConversations,
  markConversationRead,
  processFacebookWebhook,
  replyToComment,
  resubscribeTenant,
  sendConversationText,
} from "../services/facebook/facebook.service";

const stateSecret = (): string => config.jwtAccessSecret || "dev";

function tenantId(req: Request): string | null {
  return req.auth?.tenantId ?? null;
}

function fail(res: Response, err: unknown): void {
  if (err instanceof FacebookServiceError) {
    sendError(res, err.code, err.message, err.status);
    return;
  }
  if (err instanceof MetaApiError) {
    sendError(res, "META_API_ERROR", err.message, err.status);
    return;
  }
  sendError(
    res,
    "FACEBOOK_ERROR",
    err instanceof Error ? err.message : "Facebook integration error",
    500,
  );
}

const RETURN_PATHS = new Set(["/integrations", "/social"]);

function resolveReturnTo(raw: unknown): string {
  return typeof raw === "string" && RETURN_PATHS.has(raw) ? raw : "/integrations";
}

function goToFrontend(res: Response, path: string, params: string): void {
  res.redirect(`${primaryFrontendUrl()}${resolveReturnTo(path)}?${params}`);
}

/** GET /api/v1/webhooks/facebook — Meta challenge verification (same VERIFY_TOKEN). */
export function verifyFacebook(req: Request, res: Response): void {
  const result = parseVerifyQuery(req.query as Record<string, string>);
  if (!result.ok) {
    sendError(res, "WEBHOOK_VERIFY_FAILED", "Webhook verification failed", 403);
    return;
  }
  res.status(200).type("text/plain").send(result.challenge);
}

/** POST /api/v1/webhooks/facebook — Page DMs + feed comments. HMAC-verified, fast-ack. */
export function receiveFacebook(req: Request, res: Response): void {
  const appSecret = process.env.META_APP_SECRET ?? "";
  const altSecret = process.env.META_APP_SECRET_IG ?? "";
  if (appSecret || altSecret) {
    const raw = (req as Request & { rawBody?: Buffer }).rawBody ?? JSON.stringify(req.body ?? {});
    const sig = req.headers["x-hub-signature-256"] as string | undefined;
    const okPrimary = appSecret ? verifyMetaSignature(raw, sig, appSecret) : false;
    const okAlt = altSecret ? verifyMetaSignature(raw, sig, altSecret) : false;
    if (!okPrimary && !okAlt) {
      void prisma.webhookEvent
        .create({
          data: {
            eventType: "facebook:auth_failed",
            externalEventId: `fb:authfail:${Date.now()}`,
            payloadJson: JSON.stringify({
              hint: "HMAC mismatch — check META_APP_SECRET",
              hasSig: !!sig,
            }).slice(0, 2000),
            processingStatus: "FAILED",
            errorMessage: "HMAC mismatch",
          },
        })
        .catch(() => undefined);
      sendError(res, "WEBHOOK_SIGNATURE_INVALID", "Invalid webhook signature", 403);
      return;
    }
  }

  setImmediate(() => {
    void processFacebookWebhook(req.body, (event) => {
      void handleFacebookInboundAi(event).catch(() => undefined);
    }).catch(() => undefined);
  });
  sendSuccess(res, { ack: true });
}

/** GET /api/v1/integrations/facebook/status (auth) — connection state for the UI. */
export async function facebookStatus(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    const connection = await getConnection(tid);
    sendSuccess(res, {
      configured: facebookConfigured(),
      connected: !!connection && connection.status === "ACTIVE",
      tokenExpiresAt: connection?.tokenExpiresAt ?? null,
      pages:
        connection?.pages.map((page) => ({
          pageId: page.pageId,
          name: page.name,
          category: page.category,
          pictureUrl: page.pictureUrl,
          status: page.status,
          subscribed: Boolean(page.subscribedAt),
        })) ?? [],
    });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/integrations/facebook/connect (auth) → { loginUrl } */
export function facebookConnect(req: Request, res: Response): void {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  if (!facebookConfigured()) {
    sendError(
      res,
      "FACEBOOK_NOT_CONFIGURED",
      "Set META_APP_ID, META_APP_SECRET and FACEBOOK_CONFIG_ID in the API environment",
      503,
    );
    return;
  }
  const returnTo = resolveReturnTo(req.body?.returnTo);
  const state = jwt.sign(
    { tenantId: tid, userId: req.auth?.userId, purpose: "facebook_connect", returnTo },
    stateSecret(),
    { expiresIn: "10m" },
  );
  sendSuccess(res, { loginUrl: facebookLoginUrl(state) });
}

/** GET /api/v1/integrations/facebook/callback?code&state (public, Facebook redirects here). */
export async function facebookCallback(req: Request, res: Response): Promise<void> {
  const q = req.query as Record<string, string | undefined>;
  if (q.error) {
    const reason = q.error_description ?? q.error_reason ?? q.error;
    goToFrontend(res, "/integrations", `facebook=error&reason=${encodeURIComponent(reason)}`);
    return;
  }
  if (!q.code || !q.state) {
    res.status(400).send("Missing code/state");
    return;
  }

  let tenantIdFromState = "";
  let returnTo = "/integrations";
  try {
    const decoded = jwt.verify(q.state, stateSecret()) as { tenantId?: string; returnTo?: string };
    if (!decoded.tenantId) throw new Error("Missing tenantId");
    tenantIdFromState = decoded.tenantId;
    returnTo = resolveReturnTo(decoded.returnTo);
  } catch {
    res.status(403).send("State expired — reconnect from the app");
    return;
  }

  try {
    const pages = await connectTenant(tenantIdFromState, q.code);
    goToFrontend(res, returnTo, `facebook=connected&pages=${pages.length}`);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "connect_failed";
    goToFrontend(res, returnTo, `facebook=error&reason=${encodeURIComponent(reason)}`);
  }
}

/** DELETE /api/v1/integrations/facebook/disconnect (auth) */
export async function facebookDisconnect(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    await disconnectTenant(tid);
    sendSuccess(res, { disconnected: true });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/integrations/facebook/resubscribe (auth) — re-apply Page webhook fields. */
export async function facebookResubscribe(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    const result = await resubscribeTenant(tid);
    sendSuccess(res, result);
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/integrations/facebook/comments?pageId=&limit= (auth) */
export async function facebookComments(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  const pageId = typeof req.query.pageId === "string" ? req.query.pageId : undefined;
  const requestedLimit = Number(req.query.limit);
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : 200;
  try {
    const items = await listComments(tid, pageId, limit);
    sendSuccess(res, { items });
  } catch (err) {
    fail(res, err);
  }
}

const commentReplySchema = z.object({ message: z.string().trim().min(1).max(8000) });

/** POST /api/v1/integrations/facebook/comments/:id/reply (auth) — public reply. */
export async function facebookCommentReply(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  const parsed = commentReplySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "message is required", 400, parsed.error.flatten());
    return;
  }
  try {
    const comment = await replyToComment(tid, req.params.id, parsed.data.message);
    sendSuccess(res, { comment });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/integrations/facebook/conversations?pageId= (auth) */
export async function facebookConversations(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  const pageId = typeof req.query.pageId === "string" ? req.query.pageId : undefined;
  try {
    const items = await listConversations(tid, pageId);
    sendSuccess(res, { items });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/integrations/facebook/conversations/:id (auth) — thread + messages. */
export async function facebookThread(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    const thread = await getThread(tid, req.params.id);
    sendSuccess(res, thread);
  } catch (err) {
    fail(res, err);
  }
}

const sendSchema = z.object({ text: z.string().trim().min(1).max(2000) });

/** POST /api/v1/integrations/facebook/conversations/:id/messages (auth) */
export async function facebookSendMessage(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "text is required (max 2000 chars)", 400, parsed.error.flatten());
    return;
  }
  try {
    const message = await sendConversationText(tid, req.params.id, parsed.data.text);
    sendSuccess(res, { message });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/integrations/facebook/conversations/:id/read (auth) */
export async function facebookMarkRead(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) {
    sendError(res, "UNAUTHORIZED", "Missing auth", 401);
    return;
  }
  try {
    await markConversationRead(tid, req.params.id);
    sendSuccess(res, { read: true });
  } catch (err) {
    fail(res, err);
  }
}
