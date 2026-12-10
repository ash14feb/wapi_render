import { prisma } from "../../config/prisma";
import { sendConversationText } from "../facebook/facebook.service";
import { sendInstagramText } from "../instagram/instagram.service";
import { getRuntimeAiConfig } from "./aiSettings.service";
import { runAiReply, type AiOutcome, type ChannelInboundEvent } from "./aiResponder";

function skipped(reason: string): AiOutcome {
  return { attempted: false, replySent: false, handoff: false, skippedReason: reason };
}

/** AI auto-reply for inbound Instagram DMs. Called from the webhook controller. */
export async function handleInstagramInboundAi(event: ChannelInboundEvent): Promise<AiOutcome> {
  const runtime = await getRuntimeAiConfig(event.tenantId);
  if (!runtime) return skipped("ai_not_configured");
  if (!runtime.instagramEnabled) return skipped("channel_disabled");

  const conversation = await prisma.instagramConversation.findFirst({
    where: { id: event.conversationId, tenantId: event.tenantId },
    select: { id: true, name: true, username: true },
  });
  if (!conversation) return skipped("conversation_not_found");

  const history = await prisma.instagramMessage.findMany({
    where: {
      tenantId: event.tenantId,
      conversationId: event.conversationId,
      id: { not: event.messageId },
      textContent: { not: null },
    },
    orderBy: { createdAt: "desc" },
    take: Math.max(2, runtime.historyWindow),
    select: { direction: true, textContent: true },
  });
  history.reverse();

  return runAiReply({
    channel: "INSTAGRAM",
    tenantId: event.tenantId,
    conversationId: event.conversationId,
    inboundMessageId: event.messageId,
    text: event.text,
    contactName: conversation.name ?? (conversation.username ? `@${conversation.username}` : null),
    runtime,
    history,
    sendReply: async (text) => {
      const message = await sendInstagramText(event.tenantId, event.conversationId, text.slice(0, 1000), {
        messageType: "AI",
      });
      return { id: message.id };
    },
    markHandoff: async () => {
      await prisma.instagramConversation.update({
        where: { id: event.conversationId },
        data: { status: "PENDING_HUMAN" },
      });
    },
  });
}

/** AI auto-reply for inbound Facebook Messenger DMs. Called from the webhook controller. */
export async function handleFacebookInboundAi(event: ChannelInboundEvent): Promise<AiOutcome> {
  const runtime = await getRuntimeAiConfig(event.tenantId);
  if (!runtime) return skipped("ai_not_configured");
  if (!runtime.facebookEnabled) return skipped("channel_disabled");

  const conversation = await prisma.facebookConversation.findFirst({
    where: { id: event.conversationId, tenantId: event.tenantId },
    select: { id: true, name: true, firstName: true, lastName: true },
  });
  if (!conversation) return skipped("conversation_not_found");

  const history = await prisma.facebookMessage.findMany({
    where: {
      tenantId: event.tenantId,
      conversationId: event.conversationId,
      id: { not: event.messageId },
      textContent: { not: null },
    },
    orderBy: { createdAt: "desc" },
    take: Math.max(2, runtime.historyWindow),
    select: { direction: true, textContent: true },
  });
  history.reverse();

  const fullName = [conversation.firstName, conversation.lastName].filter(Boolean).join(" ");

  return runAiReply({
    channel: "FACEBOOK",
    tenantId: event.tenantId,
    conversationId: event.conversationId,
    inboundMessageId: event.messageId,
    text: event.text,
    contactName: conversation.name ?? (fullName || null),
    runtime,
    history,
    sendReply: async (text) => {
      const message = await sendConversationText(
        event.tenantId,
        event.conversationId,
        text.slice(0, 2000),
        { messageType: "AI" },
      );
      return { id: message.id };
    },
    markHandoff: async () => {
      await prisma.facebookConversation.update({
        where: { id: event.conversationId },
        data: { status: "PENDING_HUMAN" },
      });
    },
  });
}
