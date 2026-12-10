import type { Request, Response } from "express";
import { prisma } from "../config/prisma";
import { sendError, sendSuccess } from "../utils/response";

interface UnreadCounts {
  whatsapp: number;
  instagram: number;
  facebook: number;
  total: number;
}

async function unreadCounts(tenantId: string): Promise<UnreadCounts> {
  const [whatsapp, instagram, facebook] = await Promise.all([
    prisma.message.count({
      where: { tenantId, direction: "INBOUND", status: "RECEIVED" },
    }),
    prisma.instagramConversation.aggregate({
      where: { tenantId },
      _sum: { unreadCount: true },
    }),
    prisma.facebookConversation.aggregate({
      where: { tenantId },
      _sum: { unreadCount: true },
    }),
  ]);
  const ig = instagram._sum.unreadCount ?? 0;
  const fb = facebook._sum.unreadCount ?? 0;
  return { whatsapp, instagram: ig, facebook: fb, total: whatsapp + ig + fb };
}

/** GET /api/v1/dashboard/unread — lightweight badge counts for the sidebar/tabs. */
export async function dashboardUnreadHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  sendSuccess(res, await unreadCounts(req.auth.tenantId));
}

/** GET /api/v1/dashboard/summary — tenant-scoped aggregates (no per-record scan). */
export async function dashboardSummaryHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const tenantId = req.auth.tenantId;
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const [
    messagesToday,
    deliveredToday,
    openConversations,
    totalCampaigns,
    account,
    whatsappMessages,
    instagramMessages,
    instagramComments,
    facebookMessages,
    facebookComments,
    googleReviews,
    unread,
  ] = await Promise.all([
    prisma.message.count({ where: { tenantId, createdAt: { gte: startOfDay } } }),
    prisma.message.count({ where: { tenantId, status: "DELIVERED", createdAt: { gte: startOfDay } } }),
    prisma.conversation.count({ where: { tenantId, status: "OPEN" } }),
    prisma.campaign.count({ where: { tenantId } }),
    prisma.whatsappAccount.findFirst({
      where: { tenantId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        businessName: true,
        displayPhoneNumber: true,
        wabaId: true,
        phoneNumberId: true,
        status: true,
        createdAt: true,
      },
    }),
    prisma.message.count({ where: { tenantId } }),
    prisma.instagramMessage.count({ where: { tenantId } }),
    prisma.instagramComment.count({ where: { tenantId } }),
    prisma.facebookMessage.count({ where: { tenantId } }),
    prisma.facebookComment.count({ where: { tenantId } }),
    prisma.googleReview.count({ where: { tenantId } }),
    unreadCounts(tenantId),
  ]);

  sendSuccess(res, {
    messagesToday,
    deliveredToday,
    openConversations,
    totalCampaigns,
    whatsapp: account
      ? { ...account, connected: account.status === "ACTIVE" }
      : null,
    platforms: {
      whatsapp: { messages: whatsappMessages, comments: 0 },
      instagram: { messages: instagramMessages, comments: instagramComments },
      facebook: { messages: facebookMessages, comments: facebookComments },
      googleReviews,
    },
    unread,
  });
}
