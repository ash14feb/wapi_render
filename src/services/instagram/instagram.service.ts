import { config } from "../../config/env";
import { prisma } from "../../config/prisma";
import { decryptToken, encryptToken } from "../../utils/crypto";
import {
  buildInstagramLoginUrl,
  exchangeSignupCode,
  fetchInstagramMediaInfo,
  fetchInstagramProfile,
  INSTAGRAM_MESSAGING_FIELDS,
  listAssignedInstagramAccounts,
  subscribeInstagramAccount,
  unsubscribeInstagramAccount,
} from "../meta/meta-client";
import { notifyInboundMessage, notifyNewComment } from "../mobile/push.service";

export class InstagramServiceError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = "InstagramServiceError";
    this.code = code;
    this.status = status;
  }
}

export function instagramConfigured(): boolean {
  return Boolean(config.meta.appId && config.meta.appSecret && config.meta.instagramConfigId);
}

/** Facebook Login for Business dialog URL for the Unified Login configuration. */
export function instagramLoginUrl(state: string): string {
  return buildInstagramLoginUrl({
    appId: config.meta.appId,
    configId: config.meta.instagramConfigId,
    redirectUri: config.meta.instagramRedirectUri,
    state,
    graphVersion: config.meta.instagramGraphVersion,
  });
}

function decryptConnectionToken(encrypted: string): string {
  try {
    return decryptToken(encrypted);
  } catch {
    throw new InstagramServiceError(
      "INSTAGRAM_TOKEN_UNREADABLE",
      "Stored Instagram token cannot be decrypted — reconnect the account",
      500,
    );
  }
}

/**
 * Subscribe with the full webhook set (DMs + comments); fall back to
 * messaging-only if the app configuration lacks instagram_manage_comments.
 */
async function subscribeWithFallback(igUserId: string, accessToken: string): Promise<boolean> {
  const graphVersion = config.meta.instagramGraphVersion;
  try {
    await subscribeInstagramAccount({ igUserId, accessToken, graphVersion });
    return true;
  } catch {
    try {
      await subscribeInstagramAccount({ igUserId, accessToken, graphVersion, fields: INSTAGRAM_MESSAGING_FIELDS });
      return true;
    } catch {
      return false;
    }
  }
}

export interface ConnectedInstagramAccount {
  igUserId: string;
  username: string | null;
  name: string | null;
  profilePicUrl: string | null;
  subscribedAt: Date | null;
}

export async function getConnection(tenantId: string) {
  return prisma.instagramConnection.findUnique({
    where: { tenantId },
    include: { accounts: { orderBy: { createdAt: "asc" } } },
  });
}

/**
 * Exchange the Unified Login `code`, discover every shared Instagram account,
 * subscribe each to the app's webhooks, and persist the connection.
 * One Business Integration System User token covers all shared accounts.
 */
export async function connectTenant(
  tenantId: string,
  code: string,
): Promise<ConnectedInstagramAccount[]> {
  if (!instagramConfigured()) {
    throw new InstagramServiceError(
      "INSTAGRAM_NOT_CONFIGURED",
      "Set META_APP_ID, META_APP_SECRET and INSTAGRAM_CONFIG_ID in the API environment",
      503,
    );
  }

  const version = config.meta.instagramGraphVersion;
  const { accessToken, expiresIn } = await exchangeSignupCode({
    appId: config.meta.appId,
    appSecret: config.meta.appSecret,
    code,
    redirectUri: config.meta.instagramRedirectUri,
    graphVersion: version,
  });

  const shared = await listAssignedInstagramAccounts({ accessToken, graphVersion: version });
  if (shared.length === 0) {
    throw new InstagramServiceError(
      "NO_INSTAGRAM_ACCOUNTS",
      "No Instagram professional accounts were shared. Log in with the account owner and select an account.",
      400,
    );
  }

  const tokenExpiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000) : null;
  const encryptedAccessToken = encryptToken(accessToken);
  const connection = await prisma.instagramConnection.upsert({
    where: { tenantId },
    create: { tenantId, encryptedAccessToken, tokenExpiresAt, status: "ACTIVE" },
    update: { encryptedAccessToken, tokenExpiresAt, status: "ACTIVE" },
  });

  const sharedIds = shared.map((a) => a.id);

  // Accounts previously linked to this tenant but no longer shared: unsubscribe
  // and unlink (their threads stay until the account row is removed).
  const stale = await prisma.instagramAccount.findMany({
    where: { tenantId, igUserId: { notIn: sharedIds } },
  });
  for (const account of stale) {
    await unsubscribeInstagramAccount({ igUserId: account.igUserId, accessToken, graphVersion: version }).catch(
      () => undefined,
    );
  }
  if (stale.length > 0) {
    await prisma.instagramAccount.deleteMany({ where: { tenantId, igUserId: { notIn: sharedIds } } });
  }

  const connected: ConnectedInstagramAccount[] = [];
  for (const account of shared) {
    // An account can only be linked to one tenant. If it was connected
    // elsewhere, the fresh token proves the new owner — take it over.
    await prisma.instagramAccount.deleteMany({ where: { igUserId: account.id, tenantId: { not: tenantId } } });

    const subscribed = await subscribeWithFallback(account.id, accessToken);

    const row = await prisma.instagramAccount.upsert({
      where: { igUserId: account.id },
      create: {
        tenantId,
        connectionId: connection.id,
        igUserId: account.id,
        username: account.username,
        name: account.name,
        profilePicUrl: account.profilePictureUrl,
        subscribedAt: subscribed ? new Date() : null,
      },
      update: {
        tenantId,
        connectionId: connection.id,
        username: account.username,
        name: account.name,
        profilePicUrl: account.profilePictureUrl,
        status: "ACTIVE",
        subscribedAt: subscribed ? new Date() : null,
      },
    });
    connected.push({
      igUserId: row.igUserId,
      username: row.username,
      name: row.name,
      profilePicUrl: row.profilePicUrl,
      subscribedAt: row.subscribedAt,
    });
  }

  return connected;
}

/** Unsubscribe every shared account, then remove the connection and its data. */
export async function disconnectTenant(tenantId: string): Promise<void> {
  const connection = await getConnection(tenantId);
  if (!connection) return;

  const version = config.meta.instagramGraphVersion;
  let accessToken = "";
  try {
    accessToken = decryptToken(connection.encryptedAccessToken);
  } catch {
    // Key rotated or grant revoked — still remove our side.
  }
  if (accessToken) {
    for (const account of connection.accounts) {
      await unsubscribeInstagramAccount({ igUserId: account.igUserId, accessToken, graphVersion: version }).catch(
        () => undefined,
      );
    }
  }
  await prisma.instagramConnection.delete({ where: { tenantId } });
}

/** Re-apply webhook subscriptions (e.g. after enabling comments) without re-running OAuth. */
export async function resubscribeTenant(tenantId: string): Promise<{ accounts: number; subscribed: number }> {
  const connection = await getConnection(tenantId);
  if (!connection) {
    throw new InstagramServiceError("INSTAGRAM_NOT_CONNECTED", "Connect an Instagram account first", 404);
  }
  const accessToken = decryptConnectionToken(connection.encryptedAccessToken);
  let subscribed = 0;
  for (const account of connection.accounts) {
    const ok = await subscribeWithFallback(account.igUserId, accessToken);
    await prisma.instagramAccount.update({
      where: { id: account.id },
      data: { subscribedAt: ok ? new Date() : null },
    });
    if (ok) subscribed += 1;
  }
  return { accounts: connection.accounts.length, subscribed };
}

export interface InstagramConversationView {
  id: string;
  igUserId: string;
  username: string | null;
  name: string | null;
  lastMessageText: string | null;
  lastMessageAt: Date | null;
  unreadCount: number;
  status: string;
  account: { igUserId: string; username: string | null; name: string | null; profilePicUrl: string | null };
}

function toConversationView(row: {
  id: string;
  igUserId: string;
  username: string | null;
  name: string | null;
  lastMessageText: string | null;
  lastMessageAt: Date | null;
  unreadCount: number;
  status: string;
  account: { igUserId: string; username: string | null; name: string | null; profilePicUrl: string | null };
}): InstagramConversationView {
  return {
    id: row.id,
    igUserId: row.igUserId,
    username: row.username,
    name: row.name,
    lastMessageText: row.lastMessageText,
    lastMessageAt: row.lastMessageAt,
    unreadCount: row.unreadCount,
    status: row.status,
    account: row.account,
  };
}

export async function listConversations(
  tenantId: string,
  accountIgUserId?: string,
): Promise<InstagramConversationView[]> {
  const rows = await prisma.instagramConversation.findMany({
    where: {
      tenantId,
      ...(accountIgUserId ? { account: { igUserId: accountIgUserId } } : {}),
    },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: {
      account: { select: { igUserId: true, username: true, name: true, profilePicUrl: true } },
    },
  });
  return rows.map(toConversationView);
}

export interface InstagramMediaView {
  id: string;
  caption: string | null;
  mediaType: string | null;
  mediaProductType: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  permalink: string | null;
  fetchedAt: Date;
}

export interface InstagramCommentView {
  id: string;
  igCommentId: string;
  mediaId: string | null;
  mediaProductType: string | null;
  parentId: string | null;
  fromIgUserId: string | null;
  fromUsername: string | null;
  text: string | null;
  status: string;
  commentedAt: Date | null;
  createdAt: Date;
  account: { igUserId: string; username: string | null; name: string | null; profilePicUrl: string | null };
  media: InstagramMediaView | null;
}

interface InstagramMediaRow {
  mediaId: string;
  caption: string | null;
  mediaType: string | null;
  mediaProductType: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  permalink: string | null;
  fetchedAt: Date;
}

/** Failed lookups are retried after this window instead of on every poll. */
const MEDIA_RETRY_MS = 6 * 60 * 60 * 1000;
const MEDIA_BACKFILL_LIMIT = 8;

function toMediaView(row: InstagramMediaRow): InstagramMediaView {
  return {
    id: row.mediaId,
    caption: row.caption,
    mediaType: row.mediaType,
    mediaProductType: row.mediaProductType,
    mediaUrl: row.mediaUrl,
    thumbnailUrl: row.thumbnailUrl,
    permalink: row.permalink,
    fetchedAt: row.fetchedAt,
  };
}

function mediaHasData(
  row: Pick<InstagramMediaRow, "caption" | "mediaUrl" | "thumbnailUrl" | "permalink">,
): boolean {
  return Boolean(row.caption || row.mediaUrl || row.thumbnailUrl || row.permalink);
}

async function tenantAccessToken(tenantId: string): Promise<string | null> {
  const connection = await prisma.instagramConnection.findUnique({ where: { tenantId } });
  if (!connection || connection.status !== "ACTIVE") return null;
  try {
    return decryptToken(connection.encryptedAccessToken);
  } catch {
    return null;
  }
}

/** Fetch and cache one post's metadata; failures are negative-cached for MEDIA_RETRY_MS. */
async function ensureMediaMetadata(
  tenantId: string,
  mediaId: string,
  accessToken: string,
): Promise<InstagramMediaView> {
  const existing = await prisma.instagramMedia.findUnique({
    where: { tenantId_mediaId: { tenantId, mediaId } },
  });
  if (existing && (mediaHasData(existing) || Date.now() - existing.fetchedAt.getTime() < MEDIA_RETRY_MS)) {
    return toMediaView(existing);
  }

  const info = await fetchInstagramMediaInfo({
    mediaId,
    accessToken,
    graphVersion: config.meta.instagramGraphVersion,
  });
  const data = {
    caption: info?.caption ?? null,
    mediaType: info?.mediaType ?? null,
    mediaProductType: info?.mediaProductType ?? null,
    mediaUrl: info?.mediaUrl ?? null,
    thumbnailUrl: info?.thumbnailUrl ?? null,
    permalink: info?.permalink ?? null,
    fetchedAt: new Date(),
  };
  const row = await prisma.instagramMedia.upsert({
    where: { tenantId_mediaId: { tenantId, mediaId } },
    create: { tenantId, mediaId, ...data },
    update: data,
  });
  return toMediaView(row);
}

/**
 * Resolve post metadata for a comment list, backfilling at most a few missing
 * posts per request so a cold inbox fills in over successive polls.
 */
async function mediaForComments(
  tenantId: string,
  mediaIds: string[],
): Promise<Map<string, InstagramMediaView>> {
  const map = new Map<string, InstagramMediaView>();
  const unique = [...new Set(mediaIds)];
  if (unique.length === 0) return map;

  const cached = await prisma.instagramMedia.findMany({
    where: { tenantId, mediaId: { in: unique } },
  });
  const freshNegative = new Set<string>();
  const now = Date.now();
  for (const row of cached) {
    if (mediaHasData(row)) map.set(row.mediaId, toMediaView(row));
    else if (now - row.fetchedAt.getTime() < MEDIA_RETRY_MS) freshNegative.add(row.mediaId);
  }

  const missing = unique
    .filter((mediaId) => !map.has(mediaId) && !freshNegative.has(mediaId))
    .slice(0, MEDIA_BACKFILL_LIMIT);
  if (missing.length === 0) return map;

  const accessToken = await tenantAccessToken(tenantId);
  if (!accessToken) return map;

  const results = await Promise.allSettled(
    missing.map((mediaId) => ensureMediaMetadata(tenantId, mediaId, accessToken)),
  );
  for (const result of results) {
    if (result.status === "fulfilled" && mediaHasData(result.value)) {
      map.set(result.value.id, result.value);
    }
  }
  return map;
}

export async function listComments(
  tenantId: string,
  accountIgUserId?: string,
  limit = 200,
): Promise<InstagramCommentView[]> {
  const rows = await prisma.instagramComment.findMany({
    where: {
      tenantId,
      status: "ACTIVE",
      ...(accountIgUserId ? { account: { igUserId: accountIgUserId } } : {}),
    },
    orderBy: [{ commentedAt: "desc" }, { createdAt: "desc" }],
    take: Math.min(Math.max(limit, 1), 500),
    include: {
      account: { select: { igUserId: true, username: true, name: true, profilePicUrl: true } },
    },
  });
  const mediaByMediaId = await mediaForComments(
    tenantId,
    rows.map((row) => row.mediaId).filter((mediaId): mediaId is string => Boolean(mediaId)),
  );
  return rows.map((row) => ({
    id: row.id,
    igCommentId: row.igCommentId,
    mediaId: row.mediaId,
    mediaProductType: row.mediaProductType,
    parentId: row.parentId,
    fromIgUserId: row.fromIgUserId,
    fromUsername: row.fromUsername,
    text: row.text,
    status: row.status,
    commentedAt: row.commentedAt,
    createdAt: row.createdAt,
    account: row.account,
    media: row.mediaId ? mediaByMediaId.get(row.mediaId) ?? null : null,
  }));
}

/** Public reply from the connected account to a customer comment. */
export async function replyToComment(tenantId: string, commentId: string, message: string) {
  const comment = await prisma.instagramComment.findFirst({
    where: { id: commentId, tenantId },
    include: { account: { include: { connection: true } } },
  });
  if (!comment) {
    throw new InstagramServiceError("INSTAGRAM_COMMENT_NOT_FOUND", "Comment not found", 404);
  }
  if (comment.account.status !== "ACTIVE") {
    throw new InstagramServiceError("INSTAGRAM_ACCOUNT_INACTIVE", "This Instagram account is disconnected", 409);
  }

  const accessToken = decryptConnectionToken(comment.account.connection.encryptedAccessToken);
  const version = config.meta.instagramGraphVersion;
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(comment.igCommentId)}/replies`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ message }),
    });
  } catch (err) {
    throw new InstagramServiceError(
      "INSTAGRAM_COMMENT_REPLY_FAILED",
      `Meta request failed: ${err instanceof Error ? err.message : "network error"}`,
      502,
    );
  }

  const body = (await res.json().catch(() => null)) as
    | { id?: string; error?: { message?: string } }
    | null;
  if (!res.ok) {
    throw new InstagramServiceError(
      "INSTAGRAM_COMMENT_REPLY_FAILED",
      body?.error?.message ?? `Instagram reply failed (HTTP ${res.status})`,
      502,
    );
  }
  if (!body?.id) {
    throw new InstagramServiceError("INSTAGRAM_COMMENT_REPLY_FAILED", "Instagram did not return a reply id", 502);
  }

  const igCommentId = String(body.id);
  const now = new Date();
  return prisma.instagramComment.upsert({
    where: { tenantId_igCommentId: { tenantId, igCommentId } },
    create: {
      tenantId,
      instagramAccountId: comment.instagramAccountId,
      igCommentId,
      mediaId: comment.mediaId,
      mediaProductType: comment.mediaProductType,
      parentId: comment.igCommentId,
      fromIgUserId: comment.account.igUserId,
      fromUsername: comment.account.username,
      text: message,
      status: "ACTIVE",
      commentedAt: now,
    },
    update: { text: message, status: "ACTIVE" },
  });
}

export async function getThread(tenantId: string, conversationId: string) {
  const conversation = await prisma.instagramConversation.findFirst({
    where: { id: conversationId, tenantId },
    include: {
      account: { select: { igUserId: true, username: true, name: true, profilePicUrl: true } },
    },
  });
  if (!conversation) {
    throw new InstagramServiceError("INSTAGRAM_CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  }
  const rows = await prisma.instagramMessage.findMany({
    where: { conversationId, tenantId },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  // Safety net for rows stored before idempotent inserts / without the unique
  // index: one bubble per Meta mid.
  const seen = new Set<string>();
  const messages = rows.filter((m) => {
    if (!m.igMessageId) return true;
    if (seen.has(m.igMessageId)) return false;
    seen.add(m.igMessageId);
    return true;
  });
  return { conversation: toConversationView(conversation), messages };
}

export async function markConversationRead(tenantId: string, conversationId: string): Promise<void> {
  const updated = await prisma.instagramConversation.updateMany({
    where: { id: conversationId, tenantId },
    data: { unreadCount: 0 },
  });
  if (updated.count === 0) {
    throw new InstagramServiceError("INSTAGRAM_CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  }
}

export async function sendInstagramText(
  tenantId: string,
  conversationId: string,
  text: string,
  options: { messageType?: string } = {},
) {
  const conversation = await prisma.instagramConversation.findFirst({
    where: { id: conversationId, tenantId },
    include: {
      account: { include: { connection: true } },
    },
  });
  if (!conversation) {
    throw new InstagramServiceError("INSTAGRAM_CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  }
  if (conversation.account.status !== "ACTIVE") {
    throw new InstagramServiceError("INSTAGRAM_ACCOUNT_INACTIVE", "This Instagram account is disconnected", 409);
  }

  const accessToken = decryptConnectionToken(conversation.account.connection.encryptedAccessToken);
  const version = config.meta.instagramGraphVersion;
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(conversation.account.igUserId)}/messages`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ recipient: { id: conversation.igUserId }, message: { text } }),
    });
  } catch (err) {
    throw new InstagramServiceError(
      "INSTAGRAM_SEND_FAILED",
      `Meta request failed: ${err instanceof Error ? err.message : "network error"}`,
      502,
    );
  }

  const body = (await res.json().catch(() => null)) as
    | { message_id?: string; id?: string; error?: { message?: string; code?: number } }
    | null;
  if (!res.ok) {
    throw new InstagramServiceError(
      "INSTAGRAM_SEND_FAILED",
      body?.error?.message ?? `Instagram send failed (HTTP ${res.status})`,
      502,
    );
  }

  const mid = body?.message_id ?? body?.id ?? null;
  const now = new Date();
  // The echo webhook can beat this response; don't insert a second row.
  const existingByMid = mid
    ? await prisma.instagramMessage.findFirst({ where: { tenantId, igMessageId: mid } })
    : null;
  let message = existingByMid;
  if (!message) try {
    message = await prisma.instagramMessage.create({
      data: {
        tenantId,
        conversationId,
        igMessageId: mid,
        direction: "OUTBOUND",
        messageType: options.messageType ?? "TEXT",
        textContent: text,
        status: "SENT",
        messageTimestamp: now,
      },
    });
  } catch (err) {
    // The webhook echo may have stored this mid first — reuse that row.
    if ((err as { code?: string }).code !== "P2002") throw err;
    const existing = mid
      ? await prisma.instagramMessage.findFirst({ where: { tenantId, igMessageId: mid } })
      : null;
    if (!existing) throw err;
    message = existing;
  }

  await prisma.instagramConversation.update({
    where: { id: conversationId },
    data: { lastMessageText: text, lastMessageAt: now },
  });
  return message;
}

interface AccountForWebhook {
  id: string;
  tenantId: string;
  igUserId: string;
  username: string | null;
  connection: { encryptedAccessToken: string; status: string };
}

/** Fired for each newly stored inbound DM; the webhook controller hooks AI here. */
export interface InstagramInboundEvent {
  tenantId: string;
  conversationId: string;
  messageId: string;
  text: string;
  contactName: string | null;
}

export type InstagramInboundHandler = (event: InstagramInboundEvent) => void;

/**
 * Persist Unified Login messaging webhooks into the standalone Instagram inbox.
 * entry.id is the professional account; sender.id is the customer IGSID.
 * Idempotent on the Meta message id (mid).
 */
export async function processInstagramWebhook(
  payload: unknown,
  onInbound?: InstagramInboundHandler,
): Promise<{ applied: number }> {
  const entries = Array.isArray((payload as { entry?: unknown[] })?.entry)
    ? ((payload as { entry: unknown[] }).entry as Array<Record<string, unknown>>)
    : [];
  let applied = 0;

  for (const entry of entries) {
    const accountIgId = entry?.id ? String(entry.id) : "";
    const account = accountIgId
      ? ((await prisma.instagramAccount.findUnique({
          where: { igUserId: accountIgId },
          include: { connection: { select: { encryptedAccessToken: true, status: true } } },
        })) as AccountForWebhook | null)
      : null;

    if (!account || account.connection.status !== "ACTIVE") {
      await prisma.webhookEvent
        .create({
          data: {
            eventType: "instagram:orphan",
            externalEventId: `ig:orphan:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
            payloadJson: JSON.stringify(entry ?? {}).slice(0, 20000),
            processingStatus: "FAILED",
            errorMessage: `No connected Instagram account for entry.id=${accountIgId || "?"}`,
          },
        })
        .catch(() => undefined);
      continue;
    }

    let accessToken = "";
    try {
      accessToken = decryptToken(account.connection.encryptedAccessToken);
    } catch {
      /* profile enrichment is optional */
    }

    // Standby events belong to another app in the same account: store them,
    // but never auto-reply from our AI while that app owns the thread.
    const live = [
      ...(Array.isArray(entry.messaging) ? (entry.messaging as unknown[]) : []),
    ] as Array<Record<string, any>>;
    const standby = [
      ...(Array.isArray(entry.standby) ? (entry.standby as unknown[]) : []),
    ] as Array<Record<string, any>>;

    for (const event of live) {
      applied += await handleMessagingEvent(account, accessToken, event, onInbound);
    }
    for (const event of standby) {
      applied += await handleMessagingEvent(account, accessToken, event);
    }

    const changes = Array.isArray(entry.changes) ? (entry.changes as Array<Record<string, any>>) : [];
    for (const change of changes) {
      applied += await handleCommentChange(account, entry, change, accessToken);
    }
  }

  return { applied };
}

function toDate(value: unknown): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    const parsed = new Date(String(value));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return new Date(numeric < 1e12 ? numeric * 1000 : numeric);
}

/**
 * `comments` / `live_comments` webhook: Unified Login sends value.comment_id,
 * Business Login sends value.id. Stored separately from DM conversations.
 */
async function handleCommentChange(
  account: AccountForWebhook,
  entry: Record<string, unknown>,
  change: Record<string, any>,
  accessToken: string,
): Promise<number> {
  const field = String(change?.field ?? "");
  if (field !== "comments" && field !== "live_comments") return 0;

  const raw = change?.value;
  const values = Array.isArray(raw) ? raw : [raw];
  let applied = 0;

  for (const item of values) {
    const value = item as Record<string, any> | null | undefined;
    if (!value) continue;
    const commentId = value.comment_id ?? value.id;
    if (!commentId) continue;
    const igCommentId = String(commentId);
    const media = (value.media ?? {}) as Record<string, any>;
    const from = (value.from ?? {}) as Record<string, any>;
    const deleted =
      value.deleted === true ||
      value.verb === "remove" ||
      value.verb === "delete" ||
      value.action === "remove";

    if (deleted) {
      await prisma.instagramComment.updateMany({
        where: { tenantId: account.tenantId, igCommentId },
        data: { status: "DELETED" },
      });
    } else {
      const data = {
        instagramAccountId: account.id,
        mediaId: media.id ? String(media.id) : value.media_id ? String(value.media_id) : null,
        mediaProductType: media.media_product_type ? String(media.media_product_type) : null,
        parentId: value.parent_id ? String(value.parent_id) : null,
        fromIgUserId: from.id ? String(from.id) : null,
        fromUsername: from.username ? String(from.username) : null,
        text: typeof value.text === "string" ? value.text.slice(0, 2000) : null,
        status: "ACTIVE",
        commentedAt: toDate(value.timestamp) ?? toDate(entry?.time),
      };
      const existingComment = await prisma.instagramComment.findUnique({
        where: { tenantId_igCommentId: { tenantId: account.tenantId, igCommentId } },
        select: { id: true },
      });
      await prisma.instagramComment.upsert({
        where: { tenantId_igCommentId: { tenantId: account.tenantId, igCommentId } },
        create: { tenantId: account.tenantId, igCommentId, ...data },
        update: data,
      });
      if (!existingComment) {
        notifyNewComment(account.tenantId, {
          channel: "INSTAGRAM_COMMENT",
          commentId: igCommentId,
          title: from.username ? `@${from.username}` : account.username ? `@${account.username}` : "Instagram",
          body: data.text ?? "New comment",
        });
      }
      if (data.mediaId && accessToken) {
        await ensureMediaMetadata(account.tenantId, data.mediaId, accessToken).catch(() => undefined);
      }
    }

    await prisma.webhookEvent
      .create({
        data: {
          tenantId: account.tenantId,
          eventType: `instagram:${deleted ? "comment_removed" : "comment"}`,
          externalEventId: `ig:c:${igCommentId}${deleted ? ":removed" : ""}`,
          payloadJson: JSON.stringify({ field, value }).slice(0, 20000),
          processingStatus: "PROCESSED",
        },
      })
      .catch(() => undefined);
    applied += 1;
  }

  return applied;
}

const OUTBOUND_TWIN_WINDOW_MS = 5000;

/**
 * Instagram can echo a business-sent message with a different mid than the
 * send API response. Match the row we just stored instead of inserting a twin.
 */
async function findRecentOutboundTwin(
  tenantId: string,
  conversationId: string,
  messageType: string,
  text: string | null,
) {
  return prisma.instagramMessage.findFirst({
    where: {
      tenantId,
      conversationId,
      direction: "OUTBOUND",
      // AI replies are stored as "AI" but the echo webhook still reports TEXT.
      messageType: messageType === "TEXT" ? { in: ["TEXT", "AI"] } : messageType,
      ...(text ? { textContent: text } : {}),
      createdAt: { gte: new Date(Date.now() - OUTBOUND_TWIN_WINDOW_MS) },
    },
    orderBy: { createdAt: "desc" },
  });
}

async function handleMessagingEvent(
  account: AccountForWebhook,
  accessToken: string,
  event: Record<string, any>,
  onInbound?: InstagramInboundHandler,
): Promise<number> {
  const isEcho = event?.message?.is_echo === true || String(event?.sender?.id ?? "") === account.igUserId;
  const senderId = event?.sender?.id ? String(event.sender.id) : "";
  const recipientId = event?.recipient?.id ? String(event.recipient.id) : "";
  const counterpartId = isEcho ? recipientId : senderId;
  if (!counterpartId) return 0;

  // Seen receipt: mark outbound messages up to the read watermark as READ
  // (everything sent before the seen mid was also seen) and clear the badge.
  if (event?.read) {
    const readMid = event.read?.mid ? String(event.read.mid) : "";
    if (readMid) {
      const watermark = await prisma.instagramMessage.findFirst({
        where: { tenantId: account.tenantId, igMessageId: readMid },
        select: { conversationId: true, createdAt: true },
      });
      if (watermark) {
        await prisma.instagramMessage
          .updateMany({
            where: {
              tenantId: account.tenantId,
              conversationId: watermark.conversationId,
              direction: "OUTBOUND",
              status: { not: "READ" },
              createdAt: { lte: watermark.createdAt },
            },
            data: { status: "READ" },
          })
          .catch(() => undefined);
      }
    }
    await prisma.instagramConversation
      .updateMany({
        where: { tenantId: account.tenantId, instagramAccountId: account.id, igUserId: counterpartId },
        data: { unreadCount: 0 },
      })
      .catch(() => undefined);
    return 0;
  }

  const message = event?.message;
  const postback = event?.postback;
  if (!message && !postback) return 0;

  const direction = isEcho ? "OUTBOUND" : "INBOUND";
  const mid = message?.mid ?? postback?.mid ?? null;
  const text: string | null = message?.text ?? postback?.title ?? postback?.payload ?? null;
  const attachments: unknown[] = Array.isArray(message?.attachments) ? message.attachments : [];
  const attachmentType = (attachments[0] as { type?: string } | undefined)?.type?.toUpperCase();
  const messageType = attachments.length > 0 ? attachmentType ?? "FILE" : "TEXT";
  const timestamp = event?.timestamp ? new Date(Number(event.timestamp)) : new Date();
  const preview = text ?? (attachments.length > 0 ? `[${messageType.toLowerCase()}]` : "");

  const conversation = await prisma.instagramConversation.upsert({
    where: {
      instagramAccountId_igUserId: { instagramAccountId: account.id, igUserId: counterpartId },
    },
    create: {
      tenantId: account.tenantId,
      instagramAccountId: account.id,
      igUserId: counterpartId,
      lastMessageText: preview,
      lastMessageAt: timestamp,
    },
    update: { lastMessageText: preview, lastMessageAt: timestamp },
  });

  // Idempotency that doesn't depend on the DB unique index: Meta retries the
  // same webhook and echoes our own sends, either of which could double-insert.
  if (mid) {
    const already = await prisma.instagramMessage.findFirst({
      where: { tenantId: account.tenantId, igMessageId: String(mid) },
      select: { id: true },
    });
    if (already) return 0;
  }
  if (isEcho) {
    // Some IG echoes carry a different mid than the send API response — adopt
    // the row we stored for this send instead of inserting a twin bubble.
    const twin = await findRecentOutboundTwin(account.tenantId, conversation.id, messageType, text);
    if (twin) {
      if (mid && twin.igMessageId !== mid) {
        await prisma.instagramMessage
          .update({ where: { id: twin.id }, data: { igMessageId: String(mid) } })
          .catch(() => undefined);
      }
      return 0;
    }
  }

  let created = false;
  let createdId: string | null = null;
  try {
    const row = await prisma.instagramMessage.create({
      data: {
        tenantId: account.tenantId,
        conversationId: conversation.id,
        igMessageId: mid,
        direction,
        messageType,
        textContent: text,
        attachmentsJson: attachments.length > 0 ? JSON.stringify(attachments).slice(0, 20000) : null,
        status: direction === "INBOUND" ? "DELIVERED" : "SENT",
        messageTimestamp: timestamp,
      },
    });
    created = true;
    createdId = row.id;
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }

  if (created && direction === "INBOUND") {
    await prisma.instagramConversation
      .update({ where: { id: conversation.id }, data: { unreadCount: { increment: 1 } } })
      .catch(() => undefined);
    notifyInboundMessage(account.tenantId, {
      channel: "INSTAGRAM",
      conversationId: conversation.id,
      ...(createdId ? { messageId: createdId } : {}),
      title: conversation.name ?? (conversation.username ? `@${conversation.username}` : "Instagram"),
      body: text ?? preview ?? "New message",
    });
    if (createdId && text && text.trim()) {
      try {
        onInbound?.({
          tenantId: account.tenantId,
          conversationId: conversation.id,
          messageId: createdId,
          text,
          contactName:
            conversation.name ?? (conversation.username ? `@${conversation.username}` : null),
        });
      } catch {
        // AI auto-reply is best-effort; never fail webhook ingestion.
      }
    }
  }

  // Best-effort customer profile (username/name/photo) for new threads.
  if (created && direction === "INBOUND" && !conversation.username && accessToken) {
    const profile = await fetchInstagramProfile({
      igsid: counterpartId,
      accessToken,
      graphVersion: config.meta.instagramGraphVersion,
    });
    if (profile.username || profile.name) {
      await prisma.instagramConversation
        .update({
          where: { id: conversation.id },
          data: { username: profile.username ?? conversation.username, name: profile.name ?? conversation.name },
        })
        .catch(() => undefined);
    }
  }

  // Raw event trail for diagnostics (tenant-scoped so retries dedupe).
  await prisma.webhookEvent
    .create({
      data: {
        tenantId: account.tenantId,
        eventType: `instagram:${direction.toLowerCase()}`,
        externalEventId: mid
          ? `ig:${mid}`
          : `ig:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        payloadJson: JSON.stringify(event).slice(0, 20000),
        processingStatus: "PROCESSED",
      },
    })
    .catch(() => undefined);

  return created ? 1 : 0;
}
