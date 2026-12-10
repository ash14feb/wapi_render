import type { Request, Response } from "express";
import { prisma } from "../config/prisma";
import { sendError, sendSuccess } from "../utils/response";

interface UnreadCounts {
  whatsapp: number;
  instagram: number;
  facebook: number;
  website: number;
  instagramComments: number;
  facebookComments: number;
  total: number;
}

async function commentUnreadCounts(tenantId: string): Promise<{ instagram: number; facebook: number }> {
  const [igAccounts, fbPages] = await Promise.all([
    prisma.instagramAccount.findMany({
      where: { tenantId, lastCommentsSeenAt: { not: null } },
      select: { id: true, lastCommentsSeenAt: true },
    }),
    prisma.facebookPage.findMany({
      where: { tenantId, lastCommentsSeenAt: { not: null } },
      select: { id: true, lastCommentsSeenAt: true },
    }),
  ]);
  const [igCounts, fbCounts] = await Promise.all([
    Promise.all(
      igAccounts.map((account) =>
        prisma.instagramComment.count({
          where: {
            tenantId,
            instagramAccountId: account.id,
            status: "ACTIVE",
            OR: [
              { commentedAt: { gt: account.lastCommentsSeenAt! } },
              { commentedAt: null, createdAt: { gt: account.lastCommentsSeenAt! } },
            ],
          },
        }),
      ),
    ),
    Promise.all(
      fbPages.map((page) =>
        prisma.facebookComment.count({
          where: {
            tenantId,
            facebookPageId: page.id,
            status: "ACTIVE",
            OR: [
              { commentedAt: { gt: page.lastCommentsSeenAt! } },
              { commentedAt: null, createdAt: { gt: page.lastCommentsSeenAt! } },
            ],
          },
        }),
      ),
    ),
  ]);
  return { instagram: igCounts.reduce((sum, n) => sum + n, 0), facebook: fbCounts.reduce((sum, n) => sum + n, 0) };
}

export async function unreadCounts(tenantId: string): Promise<UnreadCounts> {
  const [whatsapp, instagram, facebook, website, comments] = await Promise.all([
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
    prisma.websiteConversation
      .aggregate({ where: { tenantId }, _sum: { unreadCount: true } })
      // Website tables may not be migrated yet — badge must not break.
      .catch(() => null),
    commentUnreadCounts(tenantId),
  ]);
  const ig = instagram._sum.unreadCount ?? 0;
  const fb = facebook._sum.unreadCount ?? 0;
  const web = website?._sum.unreadCount ?? 0;
  return {
    whatsapp,
    instagram: ig,
    facebook: fb,
    website: web,
    instagramComments: comments.instagram,
    facebookComments: comments.facebook,
    total: whatsapp + ig + fb + web,
  };
}

/** POST /api/v1/dashboard/comments/seen — clear comment badges for one platform. */
export async function dashboardCommentsSeenHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const platform = (req.body as { platform?: string } | undefined)?.platform;
  if (platform !== "instagram" && platform !== "facebook") {
    sendError(res, "INVALID_PLATFORM", "platform must be 'instagram' or 'facebook'", 400);
    return;
  }
  const now = new Date();
  if (platform === "instagram") {
    await prisma.instagramAccount.updateMany({
      where: { tenantId: req.auth.tenantId },
      data: { lastCommentsSeenAt: now },
    });
  } else {
    await prisma.facebookPage.updateMany({
      where: { tenantId: req.auth.tenantId },
      data: { lastCommentsSeenAt: now },
    });
  }
  sendSuccess(res, await unreadCounts(req.auth.tenantId));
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
    reviewFeedback,
    inviteContactsTotal,
    inviteContactsToday,
    unread,
    aiUsage,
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
    prisma.reviewFeedback.aggregate({
      where: { tenantId },
      _count: { _all: true },
      _avg: { rating: true },
    }),
    prisma.inviteContact.count({ where: { tenantId } }),
    prisma.inviteContact.count({ where: { tenantId, createdAt: { gte: startOfDay } } }),
    unreadCounts(tenantId),
    prisma.aiUsageLog
      .aggregate({
        where: { tenantId },
        _count: { _all: true },
        _sum: { promptTokens: true, completionTokens: true, totalTokens: true },
      })
      // Table may not be migrated yet — degrade to no AI stats rather than failing the whole dashboard.
      .catch(() => null),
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
    inviteContacts: { total: inviteContactsTotal, today: inviteContactsToday },
    reviewFeedback: {
      count: reviewFeedback._count._all,
      averageRating: reviewFeedback._avg.rating,
    },
    aiUsage: aiUsage
      ? {
          requests: aiUsage._count._all,
          promptTokens: aiUsage._sum.promptTokens ?? 0,
          completionTokens: aiUsage._sum.completionTokens ?? 0,
          totalTokens: aiUsage._sum.totalTokens ?? 0,
        }
      : null,
    unread,
  });
}
