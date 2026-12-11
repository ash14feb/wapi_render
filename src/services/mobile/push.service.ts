import { cert, getApps, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import { prisma } from "../../config/prisma";

// Firebase is optional: set FIREBASE_SERVICE_ACCOUNT_JSON (raw JSON or base64)
// to enable mobile push. Without it every notify call is a no-op so the rest
// of the product keeps working.
let client: Messaging | null | undefined;

function getClient(): Messaging | null {
  if (client !== undefined) return client;
  client = null;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return client;
  try {
    const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const serviceAccount = JSON.parse(json) as ServiceAccount;
    const app = getApps()[0] ?? initializeApp({ credential: cert(serviceAccount) });
    client = getMessaging(app);
  } catch (err) {
    console.warn("[push] FCM disabled:", err instanceof Error ? err.message : err);
  }
  return client;
}

export function pushEnabled(): boolean {
  return getClient() !== null;
}

const DEAD_TOKEN_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
  "messaging/invalid-argument",
]);

function clip(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export interface PushPayload {
  title: string;
  body: string;
  data: Record<string, string>;
}

export async function notifyMobileDevices(tenantId: string, payload: PushPayload): Promise<void> {
  const messaging = getClient();
  if (!messaging) return;
  const devices = await prisma.mobileDevice.findMany({
    where: { tenantId },
    select: { token: true },
  });
  if (devices.length === 0) return;
  const tokens = devices.map((d) => d.token);

  const response = await messaging.sendEachForMulticast({
    tokens,
    notification: { title: clip(payload.title, 80), body: clip(payload.body) },
    data: payload.data,
    android: {
      priority: "high",
      notification: { channelId: "unifylead_messages", sound: "default" },
    },
    apns: {
      payload: { aps: { sound: "default", badge: 1 } },
    },
  });

  const dead: string[] = [];
  response.responses.forEach((result, index) => {
    if (!result.success && DEAD_TOKEN_CODES.has(result.error?.code ?? "")) {
      dead.push(tokens[index]);
    }
  });
  if (dead.length > 0) {
    await prisma.mobileDevice.deleteMany({ where: { token: { in: dead } } }).catch(() => undefined);
  }
}

export function notifyInboundMessage(
  tenantId: string,
  input: {
    channel: "WHATSAPP" | "INSTAGRAM" | "FACEBOOK" | "WEBSITE";
    conversationId: string;
    messageId?: string;
    title: string;
    body: string;
  },
): void {
  const channelLabel =
    input.channel === "WHATSAPP"
      ? "WhatsApp"
      : input.channel === "INSTAGRAM"
        ? "Instagram"
        : input.channel === "FACEBOOK"
          ? "Facebook"
          : "Website";
  void notifyMobileDevices(tenantId, {
    title: `${input.title} · ${channelLabel}`,
    body: input.body || "New message",
    data: {
      type: "message",
      channel: input.channel,
      conversationId: input.conversationId,
      ...(input.messageId ? { messageId: input.messageId } : {}),
    },
  }).catch(() => undefined);
}

export function notifyNewComment(
  tenantId: string,
  input: {
    channel: "INSTAGRAM_COMMENT" | "FACEBOOK_COMMENT";
    commentId: string;
    title: string;
    body: string;
  },
): void {
  const channelLabel = input.channel === "INSTAGRAM_COMMENT" ? "Instagram comment" : "Facebook comment";
  void notifyMobileDevices(tenantId, {
    title: `${input.title} · ${channelLabel}`,
    body: input.body || "New comment",
    data: {
      type: "comment",
      channel: input.channel,
      commentId: input.commentId,
    },
  }).catch(() => undefined);
}
