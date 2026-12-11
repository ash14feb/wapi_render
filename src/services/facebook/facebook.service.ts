import { config } from "../../config/env";
import { prisma } from "../../config/prisma";
import { decryptToken, encryptToken } from "../../utils/crypto";
import {
  FACEBOOK_DEFAULT_FIELDS,
  FACEBOOK_MESSAGING_FIELDS,
  buildFacebookLoginUrl,
  exchangeSignupCode,
  fetchFacebookCommentInfo,
  fetchFacebookPostInfo,
  fetchFacebookProfile,
  listAssignedFacebookPages,
  replyToFacebookComment as sendCommentReply,
  sendFacebookText,
  subscribeFacebookPage,
  unsubscribeFacebookPage,
} from "../meta/meta-client";
import { notifyInboundMessage, notifyNewComment } from "../mobile/push.service";

export class FacebookServiceError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 500) {
    super(message);
    this.name = "FacebookServiceError";
    this.code = code;
    this.status = status;
  }
}

export function facebookConfigured(): boolean {
  return Boolean(config.meta.appId && config.meta.appSecret && config.meta.facebookConfigId);
}

/** Facebook Login for Business dialog URL for the Messenger/Pages configuration. */
export function facebookLoginUrl(state: string): string {
  return buildFacebookLoginUrl({
    appId: config.meta.appId,
    configId: config.meta.facebookConfigId,
    redirectUri: config.meta.facebookRedirectUri,
    state,
    graphVersion: config.meta.facebookGraphVersion,
  });
}

function decryptConnectionToken(encrypted: string): string {
  try {
    return decryptToken(encrypted);
  } catch {
    throw new FacebookServiceError(
      "FACEBOOK_TOKEN_UNREADABLE",
      "Stored Facebook token cannot be decrypted — reconnect the account",
      500,
    );
  }
}

const PROFILE_RETRY_MS = 10 * 60 * 1000;
const profileLookupRetryAt = new Map<string, number>();

function profileLookupAllowed(key: string): boolean {
  const now = Date.now();
  if ((profileLookupRetryAt.get(key) ?? 0) > now) return false;
  profileLookupRetryAt.set(key, now + PROFILE_RETRY_MS);
  if (profileLookupRetryAt.size > 5000) {
    for (const [k, until] of profileLookupRetryAt) {
      if (until <= now) profileLookupRetryAt.delete(k);
    }
  }
  return true;
}

interface ProfileTarget {
  id: string;
  psid: string;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  profilePicUrl: string | null;
}

/** Best-effort name/photo lookup; Meta only returns these with Business Asset User Profile Access. */
async function enrichConversationProfile(conversation: ProfileTarget, pageToken: string): Promise<void> {
  if (!profileLookupAllowed(`fb:${conversation.psid}`)) return;
  const profile = await fetchFacebookProfile({
    psid: conversation.psid,
    pageAccessToken: pageToken,
    graphVersion: config.meta.facebookGraphVersion,
  });
  if (!profile.name && !profile.firstName && !profile.lastName && !profile.profilePicUrl) return;
  await prisma.facebookConversation
    .update({
      where: { id: conversation.id },
      data: {
        name: profile.name ?? conversation.name,
        firstName: profile.firstName ?? conversation.firstName,
        lastName: profile.lastName ?? conversation.lastName,
        profilePicUrl: profile.profilePicUrl ?? conversation.profilePicUrl,
      },
    })
    .catch(() => undefined);
}

/** Subscribe with messaging + feed; fall back to messaging-only if the app lacks pages_manage_engagement. */
async function subscribeWithFallback(pageId: string, pageAccessToken: string): Promise<boolean> {
  const graphVersion = config.meta.facebookGraphVersion;
  try {
    await subscribeFacebookPage({ pageId, pageAccessToken, graphVersion, fields: FACEBOOK_DEFAULT_FIELDS });
    return true;
  } catch {
    try {
      await subscribeFacebookPage({ pageId, pageAccessToken, graphVersion, fields: FACEBOOK_MESSAGING_FIELDS });
      return true;
    } catch {
      return false;
    }
  }
}

export interface ConnectedFacebookPage {
  pageId: string;
  name: string | null;
  category: string | null;
  pictureUrl: string | null;
  subscribedAt: Date | null;
}

export async function getConnection(tenantId: string) {
  return prisma.facebookConnection.findUnique({
    where: { tenantId },
    include: { pages: { orderBy: { createdAt: "asc" } } },
  });
}

/**
 * Exchange the Facebook Login for Business `code`, discover every Page shared
 * with the app, subscribe each to Page webhooks, and persist the connection.
 * Each Page keeps its own Page access token for Send API calls.
 */
export async function connectTenant(
  tenantId: string,
  code: string,
): Promise<ConnectedFacebookPage[]> {
  if (!facebookConfigured()) {
    throw new FacebookServiceError(
      "FACEBOOK_NOT_CONFIGURED",
      "Set META_APP_ID, META_APP_SECRET and FACEBOOK_CONFIG_ID in the API environment",
      503,
    );
  }

  const version = config.meta.facebookGraphVersion;
  const { accessToken, expiresIn } = await exchangeSignupCode({
    appId: config.meta.appId,
    appSecret: config.meta.appSecret,
    code,
    redirectUri: config.meta.facebookRedirectUri,
    graphVersion: version,
  });

  const shared = (await listAssignedFacebookPages({ accessToken, graphVersion: version })).filter(
    (page) => Boolean(page.accessToken),
  );
  if (shared.length === 0) {
    throw new FacebookServiceError(
      "NO_FACEBOOK_PAGES",
      "No Facebook Pages were shared. Assign at least one Page to the business/system user and try again.",
      400,
    );
  }

  const tokenExpiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000) : null;
  const encryptedAccessToken = encryptToken(accessToken);
  const connection = await prisma.facebookConnection.upsert({
    where: { tenantId },
    create: { tenantId, encryptedAccessToken, tokenExpiresAt, status: "ACTIVE" },
    update: { encryptedAccessToken, tokenExpiresAt, status: "ACTIVE" },
  });

  const sharedIds = shared.map((page) => page.id);

  // Pages previously linked but no longer shared: unsubscribe and unlink.
  const stale = await prisma.facebookPage.findMany({
    where: { tenantId, pageId: { notIn: sharedIds } },
  });
  for (const page of stale) {
    try {
      await unsubscribeFacebookPage({
        pageId: page.pageId,
        pageAccessToken: decryptToken(page.encryptedPageToken),
        graphVersion: version,
      });
    } catch {
      /* best effort */
    }
  }
  if (stale.length > 0) {
    await prisma.facebookPage.deleteMany({ where: { tenantId, pageId: { notIn: sharedIds } } });
  }

  const connected: ConnectedFacebookPage[] = [];
  for (const page of shared) {
    // A Page can only be linked to one tenant. A fresh token proves ownership.
    await prisma.facebookPage.deleteMany({
      where: { pageId: page.id, tenantId: { not: tenantId } },
    });

    const subscribed = await subscribeWithFallback(page.id, page.accessToken as string);

    const row = await prisma.facebookPage.upsert({
      where: { pageId: page.id },
      create: {
        tenantId,
        connectionId: connection.id,
        pageId: page.id,
        name: page.name ?? null,
        category: page.category ?? null,
        link: page.link ?? null,
        pictureUrl: page.pictureUrl ?? null,
        encryptedPageToken: encryptToken(page.accessToken as string),
        subscribedAt: subscribed ? new Date() : null,
      },
      update: {
        tenantId,
        connectionId: connection.id,
        name: page.name ?? null,
        category: page.category ?? null,
        link: page.link ?? null,
        pictureUrl: page.pictureUrl ?? null,
        encryptedPageToken: encryptToken(page.accessToken as string),
        status: "ACTIVE",
        subscribedAt: subscribed ? new Date() : null,
      },
    });
    connected.push({
      pageId: row.pageId,
      name: row.name,
      category: row.category,
      pictureUrl: row.pictureUrl,
      subscribedAt: row.subscribedAt,
    });
  }

  return connected;
}

/** Unsubscribe every linked Page, then remove the connection and its data. */
export async function disconnectTenant(tenantId: string): Promise<void> {
  const connection = await getConnection(tenantId);
  if (!connection) return;

  const version = config.meta.facebookGraphVersion;
  for (const page of connection.pages) {
    try {
      await unsubscribeFacebookPage({
        pageId: page.pageId,
        pageAccessToken: decryptToken(page.encryptedPageToken),
        graphVersion: version,
      });
    } catch {
      /* token may be revoked — still remove our side */
    }
  }
  await prisma.facebookConnection.delete({ where: { tenantId } });
}

/** Re-apply Page webhook subscriptions without re-running OAuth. */
export async function resubscribeTenant(tenantId: string): Promise<{ pages: number; subscribed: number }> {
  const connection = await getConnection(tenantId);
  if (!connection) {
    throw new FacebookServiceError("FACEBOOK_NOT_CONNECTED", "Connect a Facebook Page first", 404);
  }
  let subscribed = 0;
  for (const page of connection.pages) {
    let ok = false;
    try {
      ok = await subscribeWithFallback(page.pageId, decryptToken(page.encryptedPageToken));
    } catch {
      ok = false;
    }
    await prisma.facebookPage.update({
      where: { id: page.id },
      data: { subscribedAt: ok ? new Date() : null },
    });
    if (ok) subscribed += 1;
  }
  return { pages: connection.pages.length, subscribed };
}

export interface FacebookConversationView {
  id: string;
  psid: string;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  profilePicUrl: string | null;
  lastMessageText: string | null;
  lastMessageAt: Date | null;
  unreadCount: number;
  status: string;
  page: { pageId: string; name: string | null; pictureUrl: string | null };
}

function toConversationView(row: {
  id: string;
  psid: string;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  profilePicUrl: string | null;
  lastMessageText: string | null;
  lastMessageAt: Date | null;
  unreadCount: number;
  status: string;
  page: { pageId: string; name: string | null; pictureUrl: string | null };
}): FacebookConversationView {
  return {
    id: row.id,
    psid: row.psid,
    name: row.name,
    firstName: row.firstName,
    lastName: row.lastName,
    profilePicUrl: row.profilePicUrl,
    lastMessageText: row.lastMessageText,
    lastMessageAt: row.lastMessageAt,
    unreadCount: row.unreadCount,
    status: row.status,
    page: {
      pageId: row.page.pageId,
      name: row.page.name,
      pictureUrl: row.page.pictureUrl,
    },
  };
}

export async function listConversations(
  tenantId: string,
  pageId?: string,
): Promise<FacebookConversationView[]> {
  const rows = await prisma.facebookConversation.findMany({
    where: {
      tenantId,
      ...(pageId ? { page: { pageId } } : {}),
    },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: {
      page: { select: { pageId: true, name: true, pictureUrl: true, encryptedPageToken: true } },
    },
  });

  // Older threads were stored before profile access was granted; retry a few
  // nameless ones per poll so names land without waiting for a new message.
  for (const row of rows.filter((r) => !r.name && !r.firstName).slice(0, 3)) {
    let pageToken: string;
    try {
      pageToken = decryptToken(row.page.encryptedPageToken);
    } catch {
      continue;
    }
    void enrichConversationProfile(row, pageToken).catch(() => undefined);
  }

  return rows.map(toConversationView);
}

export async function getThread(tenantId: string, conversationId: string) {
  const conversation = await prisma.facebookConversation.findFirst({
    where: { id: conversationId, tenantId },
    include: {
      page: { select: { pageId: true, name: true, pictureUrl: true } },
    },
  });
  if (!conversation) {
    throw new FacebookServiceError("FACEBOOK_CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  }
  const rows = await prisma.facebookMessage.findMany({
    where: { conversationId, tenantId },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const seen = new Set<string>();
  const messages = rows.filter((message) => {
    if (!message.fbMessageId) return true;
    if (seen.has(message.fbMessageId)) return false;
    seen.add(message.fbMessageId);
    return true;
  });
  return { conversation: toConversationView(conversation), messages };
}

export async function markConversationRead(tenantId: string, conversationId: string): Promise<void> {
  const updated = await prisma.facebookConversation.updateMany({
    where: { id: conversationId, tenantId },
    data: { unreadCount: 0 },
  });
  if (updated.count === 0) {
    throw new FacebookServiceError("FACEBOOK_CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  }
}

export async function sendConversationText(
  tenantId: string,
  conversationId: string,
  text: string,
  options: { messageType?: string } = {},
) {
  const conversation = await prisma.facebookConversation.findFirst({
    where: { id: conversationId, tenantId },
    include: {
      page: { include: { connection: true } },
    },
  });
  if (!conversation) {
    throw new FacebookServiceError("FACEBOOK_CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  }
  if (conversation.page.status !== "ACTIVE") {
    throw new FacebookServiceError("FACEBOOK_PAGE_INACTIVE", "This Facebook Page is disconnected", 409);
  }

  const pageToken = decryptToken(conversation.page.encryptedPageToken);
  const mid = await sendFacebookText({
    pageId: conversation.page.pageId,
    pageAccessToken: pageToken,
    graphVersion: config.meta.facebookGraphVersion,
    recipientId: conversation.psid,
    text,
  });

  const now = new Date();
  // The echo webhook can beat this response; don't insert a second row.
  const existingByMid = await prisma.facebookMessage.findFirst({ where: { tenantId, fbMessageId: mid } });
  let message = existingByMid;
  if (!message) {
    try {
      message = await prisma.facebookMessage.create({
        data: {
          tenantId,
          conversationId,
          fbMessageId: mid,
          direction: "OUTBOUND",
          messageType: options.messageType ?? "TEXT",
          textContent: text,
          status: "SENT",
          messageTimestamp: now,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err;
      const existing = await prisma.facebookMessage.findFirst({ where: { tenantId, fbMessageId: mid } });
      if (!existing) throw err;
      message = existing;
    }
  }

  await prisma.facebookConversation.update({
    where: { id: conversationId },
    data: { lastMessageText: text, lastMessageAt: now },
  });
  return message;
}

export interface FacebookPostView {
  id: string;
  message: string | null;
  permalinkUrl: string | null;
  fullPicture: string | null;
  postType: string | null;
  fetchedAt: Date;
}

export interface FacebookCommentView {
  id: string;
  fbCommentId: string;
  postId: string | null;
  parentId: string | null;
  fromId: string | null;
  fromName: string | null;
  text: string | null;
  status: string;
  commentedAt: Date | null;
  createdAt: Date;
  page: { pageId: string; name: string | null; pictureUrl: string | null };
  post: FacebookPostView | null;
}

interface FacebookPostRow {
  postId: string;
  message: string | null;
  permalinkUrl: string | null;
  fullPicture: string | null;
  postType: string | null;
  fetchedAt: Date;
}

/** Failed lookups are retried after this window instead of on every poll. */
const POST_RETRY_MS = 6 * 60 * 60 * 1000;
const POST_BACKFILL_LIMIT = 8;
const COMMENT_TEXT_RETRY_MS = 6 * 60 * 60 * 1000;
const COMMENT_TEXT_BACKFILL_LIMIT = 8;
const commentTextRetryAt = new Map<string, number>();

function postHasData(row: Pick<FacebookPostRow, "message" | "permalinkUrl" | "fullPicture">): boolean {
  return Boolean(row.message || row.permalinkUrl || row.fullPicture);
}

function toPostView(row: FacebookPostRow): FacebookPostView {
  return {
    id: row.postId,
    message: row.message,
    permalinkUrl: row.permalinkUrl,
    fullPicture: row.fullPicture,
    postType: row.postType,
    fetchedAt: row.fetchedAt,
  };
}

/** Fetch and cache one post's metadata; failures are negative-cached for POST_RETRY_MS. */
async function ensurePostMetadata(
  tenantId: string,
  postId: string,
  pageAccessToken: string,
): Promise<FacebookPostView> {
  const existing = await prisma.facebookPost.findUnique({
    where: { tenantId_postId: { tenantId, postId } },
  });
  if (existing && (postHasData(existing) || Date.now() - existing.fetchedAt.getTime() < POST_RETRY_MS)) {
    return toPostView(existing);
  }

  const info = await fetchFacebookPostInfo({
    postId,
    pageAccessToken,
    graphVersion: config.meta.facebookGraphVersion,
  });
  const data = {
    message: info?.message ?? null,
    permalinkUrl: info?.permalinkUrl ?? null,
    fullPicture: info?.fullPicture ?? null,
    postType: info?.postType ?? null,
    fetchedAt: new Date(),
  };
  const row = await prisma.facebookPost.upsert({
    where: { tenantId_postId: { tenantId, postId } },
    create: { tenantId, postId, ...data },
    update: data,
  });
  return toPostView(row);
}

/**
 * Resolve cached posts for a comment list. post_id is "<pageId>_<postId>", so
 * the owning Page's token selects itself; backfill a few per request.
 */
async function postsForComments(
  tenantId: string,
  postIds: string[],
  tokenForPost: (postId: string) => string | undefined,
): Promise<Map<string, FacebookPostView>> {
  const map = new Map<string, FacebookPostView>();
  const unique = [...new Set(postIds)];
  if (unique.length === 0) return map;

  const cached = await prisma.facebookPost.findMany({
    where: { tenantId, postId: { in: unique } },
  });
  const freshNegative = new Set<string>();
  const now = Date.now();
  for (const row of cached) {
    if (postHasData(row)) map.set(row.postId, toPostView(row));
    else if (now - row.fetchedAt.getTime() < POST_RETRY_MS) freshNegative.add(row.postId);
  }

  const missing = unique
    .filter((postId) => !map.has(postId) && !freshNegative.has(postId))
    .slice(0, POST_BACKFILL_LIMIT);

  const results = await Promise.allSettled(
    missing.map((postId) => {
      const token = tokenForPost(postId);
      return token
        ? ensurePostMetadata(tenantId, postId, token)
        : Promise.resolve(null);
    }),
  );
  for (const result of results) {
    if (result.status === "fulfilled" && result.value && postHasData(result.value)) {
      map.set(result.value.id, result.value);
    }
  }
  return map;
}

export async function listComments(
  tenantId: string,
  pageId?: string,
  limit = 200,
): Promise<FacebookCommentView[]> {
  const rows = await prisma.facebookComment.findMany({
    where: {
      tenantId,
      status: "ACTIVE",
      ...(pageId ? { page: { pageId } } : {}),
    },
    orderBy: [{ commentedAt: "desc" }, { createdAt: "desc" }],
    take: Math.min(Math.max(limit, 1), 500),
    include: {
      page: { select: { pageId: true, name: true, pictureUrl: true, encryptedPageToken: true } },
    },
  });

  const tokens = new Map<string, string>();
  for (const row of rows) {
    if (!tokens.has(row.page.pageId)) {
      try {
        tokens.set(row.page.pageId, decryptToken(row.page.encryptedPageToken));
      } catch {
        /* skip undecryptable pages */
      }
    }
  }
  const fallbackToken = tokens.values().next().value as string | undefined;
  const tokenForPost = (postId: string): string | undefined => {
    const prefix = postId.split("_")[0];
    return tokens.get(prefix) ?? fallbackToken;
  };

  // Comments stored before pages_read_user_content was granted have no text; backfill a few per poll.
  const now = Date.now();
  const textless = rows
    .filter((row) => {
      if (row.text) return false;
      if ((commentTextRetryAt.get(row.fbCommentId) ?? 0) > now) return false;
      commentTextRetryAt.set(row.fbCommentId, now + COMMENT_TEXT_RETRY_MS);
      return true;
    })
    .slice(0, COMMENT_TEXT_BACKFILL_LIMIT);
  if (commentTextRetryAt.size > 5000) {
    for (const [k, until] of commentTextRetryAt) {
      if (until <= now) commentTextRetryAt.delete(k);
    }
  }
  if (textless.length > 0) {
    await Promise.allSettled(
      textless.map(async (row) => {
        const token = tokens.get(row.page.pageId);
        if (!token) return;
        const info = await fetchFacebookCommentInfo({
          commentId: row.fbCommentId,
          pageAccessToken: token,
          graphVersion: config.meta.facebookGraphVersion,
        });
        if (!info?.message || !info.message.trim()) return;
        const data = {
          text: info.message.slice(0, 2000),
          fromId: row.fromId ?? info.fromId ?? null,
          fromName: row.fromName ?? info.fromName ?? null,
          parentId: row.parentId ?? info.parentId ?? null,
        };
        await prisma.facebookComment.update({ where: { id: row.id }, data }).catch(() => undefined);
        Object.assign(row, data);
      }),
    );
  }

  const posts = await postsForComments(
    tenantId,
    rows.map((row) => row.postId).filter((postId): postId is string => Boolean(postId)),
    tokenForPost,
  );

  return rows.map((row) => ({
    id: row.id,
    fbCommentId: row.fbCommentId,
    postId: row.postId,
    parentId: row.parentId,
    fromId: row.fromId,
    fromName: row.fromName,
    text: row.text,
    status: row.status,
    commentedAt: row.commentedAt,
    createdAt: row.createdAt,
    page: { pageId: row.page.pageId, name: row.page.name, pictureUrl: row.page.pictureUrl },
    post: row.postId ? posts.get(row.postId) ?? null : null,
  }));
}

/** Public reply from the Page to a customer comment. */
export async function replyToComment(tenantId: string, commentId: string, message: string) {
  const comment = await prisma.facebookComment.findFirst({
    where: { id: commentId, tenantId },
    include: { page: true },
  });
  if (!comment) {
    throw new FacebookServiceError("FACEBOOK_COMMENT_NOT_FOUND", "Comment not found", 404);
  }
  if (comment.page.status !== "ACTIVE") {
    throw new FacebookServiceError("FACEBOOK_PAGE_INACTIVE", "This Facebook Page is disconnected", 409);
  }

  const pageToken = decryptToken(comment.page.encryptedPageToken);
  const fbCommentId = await sendCommentReply({
    commentId: comment.fbCommentId,
    pageAccessToken: pageToken,
    graphVersion: config.meta.facebookGraphVersion,
    message,
  });

  const now = new Date();
  return prisma.facebookComment.upsert({
    where: { tenantId_fbCommentId: { tenantId, fbCommentId } },
    create: {
      tenantId,
      facebookPageId: comment.facebookPageId,
      fbCommentId,
      postId: comment.postId,
      parentId: comment.fbCommentId,
      fromId: comment.page.pageId,
      fromName: comment.page.name,
      text: message,
      status: "ACTIVE",
      commentedAt: now,
    },
    update: { text: message, status: "ACTIVE" },
  });
}

interface PageForWebhook {
  id: string;
  tenantId: string;
  pageId: string;
  name: string | null;
  status: string;
  encryptedPageToken: string;
  connection: { status: string };
}

/** Fired for each newly stored inbound DM; the webhook controller hooks AI here. */
export interface FacebookInboundEvent {
  tenantId: string;
  conversationId: string;
  messageId: string;
  text: string;
  contactName: string | null;
}

export type FacebookInboundHandler = (event: FacebookInboundEvent) => void;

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
 * Persist Page webhooks: Messenger DMs for the inbox and `feed` comment
 * changes for the comments feed. Idempotent on Meta message/comment ids.
 */
export async function processFacebookWebhook(
  payload: unknown,
  onInbound?: FacebookInboundHandler,
): Promise<{ applied: number }> {
  const entries = Array.isArray((payload as { entry?: unknown[] })?.entry)
    ? ((payload as { entry: unknown[] }).entry as Array<Record<string, unknown>>)
    : [];
  let applied = 0;

  for (const entry of entries) {
    const pageId = entry?.id ? String(entry.id) : "";
    const page = pageId
      ? ((await prisma.facebookPage.findUnique({
          where: { pageId },
          include: { connection: { select: { status: true } } },
        })) as PageForWebhook | null)
      : null;

    if (!page || page.connection.status !== "ACTIVE" || page.status !== "ACTIVE") {
      await prisma.webhookEvent
        .create({
          data: {
            eventType: "facebook:orphan",
            externalEventId: `fb:orphan:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
            payloadJson: JSON.stringify(entry ?? {}).slice(0, 20000),
            processingStatus: "FAILED",
            errorMessage: `No connected Facebook Page for entry.id=${pageId || "?"}`,
          },
        })
        .catch(() => undefined);
      continue;
    }

    let pageToken = "";
    try {
      pageToken = decryptToken(page.encryptedPageToken);
    } catch {
      /* profile enrichment is optional */
    }

    // Standby events belong to another app on the Page: store them, but never
    // auto-reply from our AI while that app owns the thread.
    const live = [
      ...(Array.isArray(entry.messaging) ? (entry.messaging as unknown[]) : []),
    ] as Array<Record<string, any>>;
    const standby = [
      ...(Array.isArray(entry.standby) ? (entry.standby as unknown[]) : []),
    ] as Array<Record<string, any>>;

    for (const event of live) {
      applied += await handleMessagingEvent(page, pageToken, event, onInbound);
    }
    for (const event of standby) {
      applied += await handleMessagingEvent(page, pageToken, event);
    }

    const changes = Array.isArray(entry.changes) ? (entry.changes as Array<Record<string, any>>) : [];
    for (const change of changes) {
      applied += await handleFeedChange(page, entry, change, pageToken);
    }
  }

  return { applied };
}

const OUTBOUND_TWIN_WINDOW_MS = 5000;

async function findRecentOutboundTwin(
  tenantId: string,
  conversationId: string,
  messageType: string,
  text: string | null,
) {
  return prisma.facebookMessage.findFirst({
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
  page: PageForWebhook,
  pageToken: string,
  event: Record<string, any>,
  onInbound?: FacebookInboundHandler,
): Promise<number> {
  const isEcho = event?.message?.is_echo === true || String(event?.sender?.id ?? "") === page.pageId;
  const senderId = event?.sender?.id ? String(event.sender.id) : "";
  const recipientId = event?.recipient?.id ? String(event.recipient.id) : "";
  const counterpartId = isEcho ? recipientId : senderId;
  if (!counterpartId) return 0;

  // Delivery receipt: mark the referenced outbound bubbles as delivered.
  if (event?.delivery) {
    const mids: unknown[] = Array.isArray(event.delivery.mids) ? event.delivery.mids : [];
    if (mids.length > 0) {
      await prisma.facebookMessage
        .updateMany({
          where: {
            tenantId: page.tenantId,
            fbMessageId: { in: mids.map(String) },
            direction: "OUTBOUND",
          },
          data: { status: "DELIVERED" },
        })
        .catch(() => undefined);
    }
    return 0;
  }

  // Read receipt: watermark is a millisecond timestamp.
  if (event?.read) {
    const watermark = toDate(event.read.watermark);
    if (watermark) {
      await prisma.facebookMessage
        .updateMany({
          where: {
            tenantId: page.tenantId,
            conversation: { facebookPageId: page.id, psid: counterpartId },
            direction: "OUTBOUND",
            status: { not: "READ" },
            messageTimestamp: { lte: watermark },
          },
          data: { status: "READ" },
        })
        .catch(() => undefined);
    }
    await prisma.facebookConversation
      .updateMany({
        where: { tenantId: page.tenantId, facebookPageId: page.id, psid: counterpartId },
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

  const conversation = await prisma.facebookConversation.upsert({
    where: {
      facebookPageId_psid: { facebookPageId: page.id, psid: counterpartId },
    },
    create: {
      tenantId: page.tenantId,
      facebookPageId: page.id,
      psid: counterpartId,
      lastMessageText: preview,
      lastMessageAt: timestamp,
    },
    update: { lastMessageText: preview, lastMessageAt: timestamp },
  });

  if (mid) {
    const already = await prisma.facebookMessage.findFirst({
      where: { tenantId: page.tenantId, fbMessageId: String(mid) },
      select: { id: true },
    });
    if (already) return 0;
  }
  if (isEcho) {
    const twin = await findRecentOutboundTwin(page.tenantId, conversation.id, messageType, text);
    if (twin) {
      if (mid && twin.fbMessageId !== mid) {
        await prisma.facebookMessage
          .update({ where: { id: twin.id }, data: { fbMessageId: String(mid) } })
          .catch(() => undefined);
      }
      return 0;
    }
  }

  let created = false;
  let createdId: string | null = null;
  try {
    const row = await prisma.facebookMessage.create({
      data: {
        tenantId: page.tenantId,
        conversationId: conversation.id,
        fbMessageId: mid,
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
    await prisma.facebookConversation
      .update({ where: { id: conversation.id }, data: { unreadCount: { increment: 1 } } })
      .catch(() => undefined);
    notifyInboundMessage(page.tenantId, {
      channel: "FACEBOOK",
      conversationId: conversation.id,
      ...(createdId ? { messageId: createdId } : {}),
      title:
        conversation.name ||
        [conversation.firstName, conversation.lastName].filter(Boolean).join(" ") ||
        "Facebook",
      body: text ?? preview ?? "New message",
    });
    if (createdId && text && text.trim()) {
      try {
        const fullName = [conversation.firstName, conversation.lastName].filter(Boolean).join(" ");
        onInbound?.({
          tenantId: page.tenantId,
          conversationId: conversation.id,
          messageId: createdId,
          text,
          contactName: conversation.name ?? (fullName || null),
        });
      } catch {
        // AI auto-reply is best-effort; never fail webhook ingestion.
      }
    }
  }

  // Best-effort customer profile; nameless threads are retried on later inbound
  // messages (cooldown-limited) in case profile access was granted since.
  if (created && direction === "INBOUND" && !conversation.name && pageToken) {
    await enrichConversationProfile(conversation, pageToken).catch(() => undefined);
  }

  await prisma.webhookEvent
    .create({
      data: {
        tenantId: page.tenantId,
        eventType: `facebook:${direction.toLowerCase()}`,
        externalEventId: mid
          ? `fb:${mid}`
          : `fb:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        payloadJson: JSON.stringify(event).slice(0, 20000),
        processingStatus: "PROCESSED",
      },
    })
    .catch(() => undefined);

  return created ? 1 : 0;
}

/**
 * `feed` webhook: Page post/live comments. Stores separately from DM
 * conversations, mirroring the Instagram comments feed.
 */
async function handleFeedChange(
  page: PageForWebhook,
  entry: Record<string, unknown>,
  change: Record<string, any>,
  pageToken: string,
): Promise<number> {
  if (String(change?.field ?? "") !== "feed") return 0;

  const value = change?.value as Record<string, any> | null | undefined;
  if (!value || value.item !== "comment") return 0;

  const commentId = value.comment_id ?? value.id;
  if (!commentId) return 0;
  const fbCommentId = String(commentId);
  const verb = String(value.verb ?? value.action ?? "");
  const deleted = verb === "remove" || verb === "delete";

  if (deleted) {
    await prisma.facebookComment.updateMany({
      where: { tenantId: page.tenantId, fbCommentId },
      data: { status: "DELETED" },
    });
  } else {
    const from = (value.from ?? {}) as Record<string, any>;
    let text = typeof value.message === "string" && value.message.trim() ? value.message : null;
    let fromId = from.id ? String(from.id) : null;
    let fromName = from.name ? String(from.name) : null;
    let parentId = value.parent_id ? String(value.parent_id) : null;

    // Meta withholds user-generated content from the webhook when the app lacks
    // pages_read_user_content; read the comment from Graph to fill it in.
    if (!text && pageToken) {
      const info = await fetchFacebookCommentInfo({
        commentId: fbCommentId,
        pageAccessToken: pageToken,
        graphVersion: config.meta.facebookGraphVersion,
      });
      if (info) {
        text = info.message?.trim() ? info.message : text;
        fromId = fromId ?? info.fromId ?? null;
        fromName = fromName ?? info.fromName ?? null;
        parentId = parentId ?? info.parentId ?? null;
      }
    }

    const data = {
      facebookPageId: page.id,
      postId: value.post_id ? String(value.post_id) : null,
      parentId,
      fromId,
      fromName,
      text: text ? text.slice(0, 2000) : null,
      status: "ACTIVE",
      commentedAt: toDate(value.created_time) ?? toDate(entry?.time),
    };
    const existingComment = await prisma.facebookComment.findUnique({
      where: { tenantId_fbCommentId: { tenantId: page.tenantId, fbCommentId } },
      select: { id: true },
    });
    await prisma.facebookComment.upsert({
      where: { tenantId_fbCommentId: { tenantId: page.tenantId, fbCommentId } },
      create: { tenantId: page.tenantId, fbCommentId, ...data },
      update: data,
    });
    if (!existingComment) {
      notifyNewComment(page.tenantId, {
        channel: "FACEBOOK_COMMENT",
        commentId: fbCommentId,
        title: fromName || page.name || "Facebook",
        body: data.text ?? "New comment",
      });
    }
    if (data.postId && pageToken) {
      await ensurePostMetadata(page.tenantId, data.postId, pageToken).catch(() => undefined);
    }
  }

  await prisma.webhookEvent
    .create({
      data: {
        tenantId: page.tenantId,
        eventType: `facebook:${deleted ? "comment_removed" : "comment"}`,
        externalEventId: `fb:c:${fbCommentId}${deleted ? ":removed" : ""}`,
        payloadJson: JSON.stringify(value).slice(0, 20000),
        processingStatus: "PROCESSED",
      },
    })
    .catch(() => undefined);

  return 1;
}
