import { config } from "../../config/env";
import { prisma } from "../../config/prisma";
import { decryptToken, encryptToken } from "../../utils/crypto";
import {
  buildInstagramLoginUrl,
  exchangeSignupCode,
  fetchInstagramProfile,
  listAssignedInstagramAccounts,
  subscribeInstagramAccount,
  unsubscribeInstagramAccount,
} from "../meta/meta-client";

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

    const subscribed = await subscribeInstagramAccount({
      igUserId: account.id,
      accessToken,
      graphVersion: version,
    })
      .then(() => true)
      .catch(() => false);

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
  const messages = await prisma.instagramMessage.findMany({
    where: { conversationId, tenantId },
    orderBy: { createdAt: "asc" },
    take: 500,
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

export async function sendInstagramText(tenantId: string, conversationId: string, text: string) {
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
  let message;
  try {
    message = await prisma.instagramMessage.create({
      data: {
        tenantId,
        conversationId,
        igMessageId: mid,
        direction: "OUTBOUND",
        messageType: "TEXT",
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

/**
 * Persist Unified Login messaging webhooks into the standalone Instagram inbox.
 * entry.id is the professional account; sender.id is the customer IGSID.
 * Idempotent on the Meta message id (mid).
 */
export async function processInstagramWebhook(payload: unknown): Promise<{ applied: number }> {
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

    const events = [
      ...(Array.isArray(entry.messaging) ? (entry.messaging as unknown[]) : []),
      ...(Array.isArray(entry.standby) ? (entry.standby as unknown[]) : []),
    ] as Array<Record<string, any>>;

    for (const event of events) {
      applied += await handleMessagingEvent(account, accessToken, event);
    }
  }

  return { applied };
}

async function handleMessagingEvent(
  account: AccountForWebhook,
  accessToken: string,
  event: Record<string, any>,
): Promise<number> {
  const isEcho = event?.message?.is_echo === true || String(event?.sender?.id ?? "") === account.igUserId;
  const senderId = event?.sender?.id ? String(event.sender.id) : "";
  const recipientId = event?.recipient?.id ? String(event.recipient.id) : "";
  const counterpartId = isEcho ? recipientId : senderId;
  if (!counterpartId) return 0;

  // Seen receipts: clear the unread badge, nothing to store as a message.
  if (event?.read) {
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

  let created = false;
  try {
    await prisma.instagramMessage.create({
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
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }

  if (created && direction === "INBOUND") {
    await prisma.instagramConversation
      .update({ where: { id: conversation.id }, data: { unreadCount: { increment: 1 } } })
      .catch(() => undefined);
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
