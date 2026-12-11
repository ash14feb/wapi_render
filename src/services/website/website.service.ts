import { randomBytes } from "node:crypto";
import { prisma } from "../../config/prisma";
import { publish, toEventMessage } from "../realtime";
import { notifyInboundMessage } from "../mobile/push.service";

export class WebsiteServiceError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "WebsiteServiceError";
    this.code = code;
    this.status = status;
  }
}

const MAX_MESSAGES_IN_THREAD = 200;

export function generateSiteKey(): string {
  return `wsk_${randomBytes(18).toString("base64url")}`;
}

/** Accepts newline/comma separated origins such as `https://shop.example.com`. */
export function parseOrigins(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(/[\n,]+/)) {
    const value = normalizeOrigin(part);
    if (value) seen.add(value);
  }
  return [...seen];
}

export function normalizeOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Bare hostnames are accepted and upgraded to https.
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname) return null;
  return `${url.protocol}//${url.host}`.toLowerCase();
}

export function isOriginAllowed(origin: string, allowedOrigins: string): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  const requestUrl = new URL(normalized);
  for (const entry of parseOrigins(allowedOrigins)) {
    if (entry === normalized) return true;
    const wildcard = entry.match(/^(https?):\/\/\*\.([^/]+)$/);
    if (!wildcard) continue;
    if (requestUrl.protocol !== `${wildcard[1]}:`) continue;
    const base = wildcard[2];
    if (requestUrl.hostname === base || requestUrl.hostname.endsWith(`.${base}`)) return true;
  }
  return false;
}

export interface WebsiteChannelInput {
  name: string;
  agentName?: string | null;
  allowedOrigins: string;
  welcomeMessage?: string | null;
  primaryColor?: string;
  enabled?: boolean;
}

function assertChannelInput(input: { allowedOrigins: string }): void {
  if (!parseOrigins(input.allowedOrigins).length) {
    throw new WebsiteServiceError(
      "INVALID_ORIGINS",
      "Add at least one website origin, e.g. https://www.yourbrand.com",
      400,
    );
  }
}

export async function listChannels(tenantId: string) {
  const channels = await prisma.websiteChannel.findMany({
    where: { tenantId },
    orderBy: { createdAt: "asc" },
    include: { _count: { select: { conversations: true } } },
  });
  return channels.map((c) => ({
    id: c.id,
    name: c.name,
    agentName: c.agentName,
    siteKey: c.siteKey,
    allowedOrigins: parseOrigins(c.allowedOrigins),
    welcomeMessage: c.welcomeMessage,
    primaryColor: c.primaryColor,
    enabled: c.enabled,
    conversationCount: c._count.conversations,
    createdAt: c.createdAt,
  }));
}

export async function createChannel(tenantId: string, userId: string, input: WebsiteChannelInput) {
  assertChannelInput(input);
  const channel = await prisma.websiteChannel.create({
    data: {
      tenantId,
      name: input.name.trim(),
      agentName: input.agentName?.trim() || null,
      siteKey: generateSiteKey(),
      allowedOrigins: parseOrigins(input.allowedOrigins).join("\n"),
      welcomeMessage: input.welcomeMessage?.trim() || null,
      primaryColor: input.primaryColor ?? "#19b89a",
      enabled: input.enabled ?? true,
    },
  });
  await prisma.auditLog
    .create({
      data: {
        tenantId,
        userId,
        action: "website.channel.created",
        entityType: "WebsiteChannel",
        entityId: channel.id,
        metadataJson: JSON.stringify({ name: channel.name }),
      },
    })
    .catch(() => undefined);
  return channel;
}

export async function updateChannel(
  tenantId: string,
  id: string,
  input: Partial<WebsiteChannelInput>,
) {
  const existing = await prisma.websiteChannel.findFirst({ where: { id, tenantId } });
  if (!existing) throw new WebsiteServiceError("CHANNEL_NOT_FOUND", "Website channel not found", 404);
  if (input.allowedOrigins !== undefined) assertChannelInput({ ...input, allowedOrigins: input.allowedOrigins });

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name.trim();
  if (input.agentName !== undefined) data.agentName = input.agentName?.trim() || null;
  if (input.allowedOrigins !== undefined) data.allowedOrigins = parseOrigins(input.allowedOrigins).join("\n");
  if (input.welcomeMessage !== undefined) data.welcomeMessage = input.welcomeMessage?.trim() || null;
  if (input.primaryColor !== undefined) data.primaryColor = input.primaryColor;
  if (input.enabled !== undefined) data.enabled = input.enabled;
  return prisma.websiteChannel.update({ where: { id }, data });
}

export async function deleteChannel(tenantId: string, id: string): Promise<void> {
  const result = await prisma.websiteChannel.deleteMany({ where: { id, tenantId } });
  if (result.count === 0) throw new WebsiteServiceError("CHANNEL_NOT_FOUND", "Website channel not found", 404);
}

async function requirePublicChannel(siteKey: string) {
  const channel = await prisma.websiteChannel.findUnique({
    where: { siteKey },
    select: {
      id: true,
      tenantId: true,
      name: true,
      agentName: true,
      welcomeMessage: true,
      primaryColor: true,
      enabled: true,
      allowedOrigins: true,
    },
  });
  if (!channel || !channel.enabled) {
    throw new WebsiteServiceError("CHANNEL_UNAVAILABLE", "This chat widget is not available", 404);
  }
  return channel;
}

export async function getWidgetConfig(siteKey: string) {
  const channel = await requirePublicChannel(siteKey);
  return {
    name: channel.name,
    agentName: channel.agentName,
    welcomeMessage: channel.welcomeMessage,
    primaryColor: channel.primaryColor,
  };
}

export async function ensureWidgetConversation(
  siteKey: string,
  visitorId: string,
  pageUrl?: string | null,
  userAgent?: string | null,
) {
  const channel = await requirePublicChannel(siteKey);
  const conversation = await prisma.websiteConversation.upsert({
    where: { channelId_visitorId: { channelId: channel.id, visitorId } },
    update: {
      ...(pageUrl ? { pageUrl } : {}),
      ...(userAgent ? { userAgent } : {}),
    },
    create: {
      tenantId: channel.tenantId,
      channelId: channel.id,
      visitorId,
      pageUrl: pageUrl ?? null,
      userAgent: userAgent ?? null,
    },
  });
  return { channel, conversation };
}

function toWidgetMessage(m: {
  id: string;
  direction: string;
  messageType: string;
  textContent: string | null;
  status: string;
  createdAt: Date;
}) {
  return {
    id: m.id,
    direction: m.direction,
    messageType: m.messageType,
    textContent: m.textContent,
    status: m.status,
    createdAt: m.createdAt.toISOString(),
  };
}

export async function listWidgetMessages(siteKey: string, visitorId: string, since?: string) {
  const channel = await requirePublicChannel(siteKey);
  const conversation = await prisma.websiteConversation.findUnique({
    where: { channelId_visitorId: { channelId: channel.id, visitorId } },
  });
  if (!conversation) return { conversationId: null, messages: [] };

  const sinceDate = since ? new Date(since) : null;
  const validSince = sinceDate && !Number.isNaN(sinceDate.getTime()) ? sinceDate : null;

  const messages = await prisma.websiteMessage.findMany({
    where: {
      tenantId: channel.tenantId,
      conversationId: conversation.id,
      ...(validSince ? { createdAt: { gt: validSince } } : {}),
    },
    orderBy: { createdAt: validSince ? "asc" : "desc" },
    take: validSince ? 100 : 60,
    select: {
      id: true,
      direction: true,
      messageType: true,
      textContent: true,
      status: true,
      createdAt: true,
    },
  });
  if (!validSince) messages.reverse();
  return {
    conversationId: conversation.id,
    welcomeMessage: channel.welcomeMessage,
    messages: messages.map(toWidgetMessage),
  };
}

export async function sendVisitorMessage(params: {
  siteKey: string;
  visitorId: string;
  text: string;
  pageUrl?: string | null;
  userAgent?: string | null;
}) {
  const { channel, conversation } = await ensureWidgetConversation(
    params.siteKey,
    params.visitorId,
    params.pageUrl,
    params.userAgent,
  );
  const createdAt = new Date();
  const message = await prisma.websiteMessage.create({
    data: {
      tenantId: channel.tenantId,
      conversationId: conversation.id,
      direction: "INBOUND",
      messageType: "TEXT",
      textContent: params.text,
      status: "DELIVERED",
    },
  });
  await prisma.websiteConversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageText: params.text,
      lastMessageAt: createdAt,
      unreadCount: { increment: 1 },
    },
  });
  publish(channel.tenantId, {
    type: "message.created",
    conversationId: conversation.id,
    message: toEventMessage({ ...message, messageTimestamp: createdAt }),
  });
  notifyInboundMessage(channel.tenantId, {
    channel: "WEBSITE",
    conversationId: conversation.id,
    messageId: message.id,
    title: channel.name,
    body: params.text,
  });
  return {
    message: toWidgetMessage(message),
    conversationId: conversation.id,
    tenantId: channel.tenantId,
  };
}

export async function listWebsiteConversations(tenantId: string) {
  const conversations = await prisma.websiteConversation.findMany({
    where: { tenantId },
    orderBy: [{ lastMessageAt: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: { channel: { select: { id: true, name: true, primaryColor: true } } },
  });
  return conversations.map((c) => ({
    id: c.id,
    visitorId: c.visitorId,
    pageUrl: c.pageUrl,
    lastMessageText: c.lastMessageText,
    lastMessageAt: c.lastMessageAt,
    unreadCount: c.unreadCount,
    status: c.status,
    channel: c.channel,
  }));
}

export async function getWebsiteThread(tenantId: string, id: string) {
  const conversation = await prisma.websiteConversation.findFirst({
    where: { id, tenantId },
    include: { channel: { select: { id: true, name: true, primaryColor: true } } },
  });
  if (!conversation) throw new WebsiteServiceError("CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  const messages = await prisma.websiteMessage.findMany({
    where: { tenantId, conversationId: id },
    orderBy: { createdAt: "asc" },
    take: MAX_MESSAGES_IN_THREAD,
    select: {
      id: true,
      conversationId: true,
      direction: true,
      messageType: true,
      textContent: true,
      status: true,
      createdAt: true,
    },
  });
  return { conversation, messages };
}

export async function sendAgentMessage(tenantId: string, id: string, text: string) {
  const conversation = await prisma.websiteConversation.findFirst({ where: { id, tenantId } });
  if (!conversation) throw new WebsiteServiceError("CONVERSATION_NOT_FOUND", "Conversation not found", 404);
  const createdAt = new Date();
  const message = await prisma.websiteMessage.create({
    data: {
      tenantId,
      conversationId: id,
      direction: "OUTBOUND",
      messageType: "TEXT",
      textContent: text,
      status: "SENT",
    },
  });
  await prisma.websiteConversation.update({
    where: { id },
    data: { lastMessageText: text, lastMessageAt: createdAt, unreadCount: 0 },
  });
  publish(tenantId, {
    type: "message.created",
    conversationId: id,
    message: toEventMessage({ ...message, messageTimestamp: createdAt }),
  });
  return message;
}

export async function markWebsiteConversationRead(tenantId: string, id: string): Promise<void> {
  const result = await prisma.websiteConversation.updateMany({
    where: { id, tenantId },
    data: { unreadCount: 0 },
  });
  if (result.count === 0) throw new WebsiteServiceError("CONVERSATION_NOT_FOUND", "Conversation not found", 404);
}

export async function countWebsiteUnread(tenantId: string): Promise<number> {
  const agg = await prisma.websiteConversation.aggregate({
    where: { tenantId },
    _sum: { unreadCount: true },
  });
  return agg._sum.unreadCount ?? 0;
}
