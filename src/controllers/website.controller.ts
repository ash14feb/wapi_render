import fs from "node:fs";
import path from "node:path";
import type { Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/response";
import { handleWebsiteInboundAi } from "../services/ai/channelResponder";
import {
  WebsiteServiceError,
  createChannel,
  deleteChannel,
  ensureWidgetConversation,
  getWebsiteThread,
  getWidgetConfig,
  listChannels,
  listWebsiteConversations,
  listWidgetMessages,
  markWebsiteConversationRead,
  sendAgentMessage,
  sendVisitorMessage,
  updateChannel,
} from "../services/website/website.service";
import {
  websiteAgentReplySchema,
  websiteChannelCreateSchema,
  websiteChannelUpdateSchema,
  widgetSendSchema,
  widgetSessionSchema,
} from "../validators/website.validator";

function fail(res: Response, err: unknown): void {
  if (err instanceof WebsiteServiceError) {
    sendError(res, err.code, err.message, err.status);
    return;
  }
  sendError(res, "WEBSITE_ERROR", err instanceof Error ? err.message : "Website channel error", 500);
}

function siteKeyFrom(req: Request): string {
  const queryKey = req.query.key;
  if (typeof queryKey === "string" && queryKey) return queryKey;
  return req.get("x-site-key") ?? "";
}

function visitorMeta(req: Request): { pageUrl?: string; userAgent?: string } {
  return {
    userAgent: (req.get("user-agent") ?? "").slice(0, 512) || undefined,
  };
}

/** GET /api/v1/website/channels */
export async function websiteChannelsHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    sendSuccess(res, { items: await listChannels(req.auth.tenantId) });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/website/channels */
export async function websiteCreateChannelHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = websiteChannelCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid website channel", 400, parsed.error.flatten());
    return;
  }
  try {
    const channel = await createChannel(req.auth.tenantId, req.auth.userId, parsed.data);
    sendSuccess(res, { channel });
  } catch (err) {
    fail(res, err);
  }
}

/** PATCH /api/v1/website/channels/:id */
export async function websiteUpdateChannelHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = websiteChannelUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid website channel", 400, parsed.error.flatten());
    return;
  }
  try {
    const channel = await updateChannel(req.auth.tenantId, req.params.id, parsed.data);
    sendSuccess(res, { channel });
  } catch (err) {
    fail(res, err);
  }
}

/** DELETE /api/v1/website/channels/:id */
export async function websiteDeleteChannelHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    await deleteChannel(req.auth.tenantId, req.params.id);
    sendSuccess(res, { deleted: true });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/website/conversations */
export async function websiteConversationsHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    sendSuccess(res, { items: await listWebsiteConversations(req.auth.tenantId) });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/website/conversations/:id */
export async function websiteThreadHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    sendSuccess(res, await getWebsiteThread(req.auth.tenantId, req.params.id));
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/website/conversations/:id/messages */
export async function websiteSendMessageHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = websiteAgentReplySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "text is required (max 2000 chars)", 400, parsed.error.flatten());
    return;
  }
  try {
    const message = await sendAgentMessage(req.auth.tenantId, req.params.id, parsed.data.text);
    sendSuccess(res, { message });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/website/conversations/:id/read */
export async function websiteMarkReadHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    await markWebsiteConversationRead(req.auth.tenantId, req.params.id);
    sendSuccess(res, { read: true });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/public/widget/config?key= — branding for the embedded widget. */
export async function widgetConfigHandler(req: Request, res: Response): Promise<void> {
  const siteKey = siteKeyFrom(req);
  if (!siteKey) {
    sendError(res, "SITE_KEY_REQUIRED", "Missing widget key", 400);
    return;
  }
  try {
    sendSuccess(res, await getWidgetConfig(siteKey));
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/public/widget/session?key= — create or resume the visitor's conversation. */
export async function widgetSessionHandler(req: Request, res: Response): Promise<void> {
  const siteKey = siteKeyFrom(req);
  if (!siteKey) {
    sendError(res, "SITE_KEY_REQUIRED", "Missing widget key", 400);
    return;
  }
  const parsed = widgetSessionSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid session request", 400, parsed.error.flatten());
    return;
  }
  try {
    const { conversation, channel } = await ensureWidgetConversation(
      siteKey,
      parsed.data.visitorId,
      parsed.data.pageUrl,
      visitorMeta(req).userAgent,
    );
    sendSuccess(res, {
      conversationId: conversation.id,
      siteName: channel.name,
      welcomeMessage: channel.welcomeMessage,
    });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/public/widget/messages?key=&visitorId=&since= — poll for replies. */
export async function widgetPollHandler(req: Request, res: Response): Promise<void> {
  const siteKey = siteKeyFrom(req);
  const visitorId = typeof req.query.visitorId === "string" ? req.query.visitorId : "";
  if (!siteKey || !visitorId) {
    sendError(res, "VALIDATION_ERROR", "key and visitorId are required", 400);
    return;
  }
  const since = typeof req.query.since === "string" ? req.query.since : undefined;
  try {
    sendSuccess(res, await listWidgetMessages(siteKey, visitorId, since));
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/public/widget/messages?key= — visitor sends a message. */
export async function widgetSendHandler(req: Request, res: Response): Promise<void> {
  const siteKey = siteKeyFrom(req);
  if (!siteKey) {
    sendError(res, "SITE_KEY_REQUIRED", "Missing widget key", 400);
    return;
  }
  const parsed = widgetSendSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Message text is required (max 2000 chars)", 400, parsed.error.flatten());
    return;
  }
  try {
    const result = await sendVisitorMessage({
      siteKey,
      visitorId: parsed.data.visitorId,
      text: parsed.data.text,
      pageUrl: parsed.data.pageUrl,
      ...visitorMeta(req),
    });
    void handleWebsiteInboundAi({
      tenantId: result.tenantId,
      conversationId: result.conversationId,
      messageId: result.message.id,
      text: parsed.data.text,
      contactName: null,
    }).catch(() => undefined);
    sendSuccess(res, { conversationId: result.conversationId, message: result.message });
  } catch (err) {
    fail(res, err);
  }
}

function findWidgetScript(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../public/widget.js"),
    path.resolve(process.cwd(), "public/widget.js"),
    path.resolve(process.cwd(), "Backend/wapi/public/widget.js"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // try the next location
    }
  }
  return null;
}

/** GET /widget.js and /api/widget.js — the embeddable script (public, cross-origin). */
export function widgetScriptHandler(_req: Request, res: Response): void {
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Access-Control-Allow-Origin", "*");
  const file = findWidgetScript();
  if (!file) {
    res.status(404).send("/* UnifyLead widget script is unavailable on this deployment. */");
    return;
  }
  res.sendFile(file);
}
