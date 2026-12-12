import { randomUUID } from "node:crypto";
import { config } from "../../config/env";
import { prisma } from "../../config/prisma";
import { decryptToken } from "../../utils/crypto";
import {
  MetaApiError,
  createFacebookFeedPost,
  createFacebookPhotoPost,
  createFacebookVideoPost,
  createInstagramMediaContainer,
  fetchFacebookPostInfo,
  fetchInstagramMediaInfo,
  getInstagramContainerStatus,
  publishInstagramContainer,
} from "../meta/meta-client";
import type { CreateSocialPostInput } from "../../validators/social.validator";
import { resolveMediaUrl, type SocialMediaKind, type SocialPlatform } from "./imagekit.service";
import { SocialServiceError } from "./social.errors";

const IG_POLL_INTERVAL_MS = 2000;
const IG_POLL_ATTEMPTS = 25;

export interface SocialPostResult {
  platform: SocialPlatform;
  targetId: string;
  targetName: string | null;
  status: "PUBLISHED" | "FAILED" | "SCHEDULED";
  externalId?: string;
  permalinkUrl?: string;
  errorCode?: string;
  errorMessage?: string;
}

interface ResolvedTarget {
  platform: SocialPlatform;
  targetId: string;
  targetName: string | null;
  encryptedToken: string;
}

function instagramConfigured(): boolean {
  return Boolean(config.meta.appId && config.meta.appSecret && config.meta.instagramConfigId);
}

function facebookConfigured(): boolean {
  return Boolean(config.meta.appId && config.meta.appSecret && config.meta.facebookConfigId);
}

function decryptOrThrow(encrypted: string, platform: SocialPlatform): string {
  try {
    return decryptToken(encrypted);
  } catch {
    throw new SocialServiceError(
      platform === "INSTAGRAM" ? "INSTAGRAM_TOKEN_UNREADABLE" : "FACEBOOK_TOKEN_UNREADABLE",
      "Stored access token cannot be decrypted — reconnect the account",
      409,
    );
  }
}

export async function listTargets(tenantId: string) {
  const [instagramConnection, facebookConnection] = await Promise.all([
    prisma.instagramConnection.findUnique({
      where: { tenantId },
      include: {
        accounts: {
          where: { status: "ACTIVE" },
          select: { igUserId: true, username: true, name: true, profilePicUrl: true },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
    prisma.facebookConnection.findUnique({
      where: { tenantId },
      include: {
        pages: {
          where: { status: "ACTIVE" },
          select: { pageId: true, name: true, pictureUrl: true },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
  ]);

  return {
    instagram: {
      configured: instagramConfigured(),
      connected: instagramConnection?.status === "ACTIVE",
      accounts: (instagramConnection?.accounts ?? []).map((account) => ({
        igUserId: account.igUserId,
        username: account.username,
        name: account.name,
        profilePicUrl: account.profilePicUrl,
      })),
    },
    facebook: {
      configured: facebookConfigured(),
      connected: facebookConnection?.status === "ACTIVE",
      pages: (facebookConnection?.pages ?? []).map((page) => ({
        pageId: page.pageId,
        name: page.name,
        pictureUrl: page.pictureUrl,
      })),
    },
  };
}

async function resolveTargets(
  tenantId: string,
  input: CreateSocialPostInput,
): Promise<ResolvedTarget[]> {
  const wantsInstagram = input.targets.some((target) => target.platform === "INSTAGRAM");
  const wantsFacebook = input.targets.some((target) => target.platform === "FACEBOOK");

  const [instagramConnection, instagramAccounts, facebookPages] = await Promise.all([
    wantsInstagram
      ? prisma.instagramConnection.findUnique({
          where: { tenantId },
          select: { encryptedAccessToken: true, status: true },
        })
      : Promise.resolve(null),
    wantsInstagram
      ? prisma.instagramAccount.findMany({
          where: { tenantId, status: "ACTIVE" },
          select: { igUserId: true, username: true, name: true },
        })
      : Promise.resolve([]),
    wantsFacebook
      ? prisma.facebookPage.findMany({
          where: { tenantId, status: "ACTIVE" },
          select: { pageId: true, name: true, encryptedPageToken: true },
        })
      : Promise.resolve([]),
  ]);

  if (wantsInstagram && instagramConnection?.status !== "ACTIVE") {
    throw new SocialServiceError(
      "INSTAGRAM_NOT_CONNECTED",
      "Connect an Instagram account before publishing",
      409,
    );
  }

  const instagramByName = new Map(instagramAccounts.map((account) => [account.igUserId, account]));
  const facebookByName = new Map(facebookPages.map((page) => [page.pageId, page]));

  const seen = new Set<string>();
  const resolved: ResolvedTarget[] = [];
  const unknown: Array<{ platform: string; targetId: string }> = [];

  for (const target of input.targets) {
    const key = `${target.platform}:${target.targetId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (target.platform === "INSTAGRAM") {
      const account = instagramByName.get(target.targetId);
      if (!account || !instagramConnection) {
        unknown.push(target);
        continue;
      }
      resolved.push({
        platform: "INSTAGRAM",
        targetId: account.igUserId,
        targetName: account.username ?? account.name ?? account.igUserId,
        encryptedToken: instagramConnection.encryptedAccessToken,
      });
    } else {
      const page = facebookByName.get(target.targetId);
      if (!page) {
        unknown.push(target);
        continue;
      }
      resolved.push({
        platform: "FACEBOOK",
        targetId: page.pageId,
        targetName: page.name ?? page.pageId,
        encryptedToken: page.encryptedPageToken,
      });
    }
  }

  if (unknown.length > 0) {
    throw new SocialServiceError(
      "UNKNOWN_TARGET",
      "Some selected accounts are no longer connected — refresh and try again",
      400,
      { unknownTargets: unknown },
    );
  }
  return resolved;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForInstagramContainer(
  containerId: string,
  accessToken: string,
): Promise<void> {
  for (let attempt = 0; attempt < IG_POLL_ATTEMPTS; attempt += 1) {
    const { statusCode, rawStatus } = await getInstagramContainerStatus({
      containerId,
      accessToken,
      graphVersion: config.meta.instagramGraphVersion,
    });
    if (statusCode === "FINISHED" || statusCode === "PUBLISHED") return;
    if (statusCode === "ERROR" || statusCode === "EXPIRED") {
      throw new SocialServiceError(
        "IG_CONTAINER_ERROR",
        rawStatus || `Instagram could not process this media (${statusCode})`,
        422,
      );
    }
    if (attempt < IG_POLL_ATTEMPTS - 1) await sleep(IG_POLL_INTERVAL_MS);
  }
  throw new SocialServiceError(
    "IG_CONTAINER_TIMEOUT",
    "Instagram is still processing this video — wait a minute and publish again",
    504,
  );
}

async function publishToInstagram(
  target: ResolvedTarget,
  input: CreateSocialPostInput,
  mediaUrl: string | null,
): Promise<{ externalId: string; permalinkUrl?: string; containerId: string }> {
  if (!input.media || !mediaUrl) {
    throw new SocialServiceError("MEDIA_REQUIRED", "Instagram requires an image or video", 400);
  }
  const accessToken = decryptOrThrow(target.encryptedToken, "INSTAGRAM");
  const isReel = input.media.kind === "VIDEO";
  const container = await createInstagramMediaContainer({
    igUserId: target.targetId,
    accessToken,
    graphVersion: config.meta.instagramGraphVersion,
    imageUrl: isReel ? undefined : mediaUrl,
    videoUrl: isReel ? mediaUrl : undefined,
    caption: input.caption,
    isReel,
  });

  await waitForInstagramContainer(container.id, accessToken);

  const published = await publishInstagramContainer({
    igUserId: target.targetId,
    containerId: container.id,
    accessToken,
    graphVersion: config.meta.instagramGraphVersion,
  });

  const info = await fetchInstagramMediaInfo({
    mediaId: published.id,
    accessToken,
    graphVersion: config.meta.instagramGraphVersion,
  });

  return {
    externalId: published.id,
    permalinkUrl: info?.permalink,
    containerId: container.id,
  };
}

async function publishToFacebook(
  target: ResolvedTarget,
  input: CreateSocialPostInput,
  mediaUrl: string | null,
): Promise<{ externalId: string; permalinkUrl: string }> {
  const graphVersion = config.meta.facebookGraphVersion;
  const accessToken = decryptOrThrow(target.encryptedToken, "FACEBOOK");

  if (input.media?.kind === "IMAGE" && mediaUrl) {
    const photo = await createFacebookPhotoPost({
      pageId: target.targetId,
      pageAccessToken: accessToken,
      graphVersion,
      url: mediaUrl,
      caption: input.caption,
    });
    const externalId = photo.postId ?? photo.id;
    const info = await fetchFacebookPostInfo({
      postId: externalId,
      pageAccessToken: accessToken,
      graphVersion,
    });
    return {
      externalId,
      permalinkUrl: info?.permalinkUrl ?? `https://www.facebook.com/${externalId}`,
    };
  }

  if (input.media?.kind === "VIDEO" && mediaUrl) {
    const video = await createFacebookVideoPost({
      pageId: target.targetId,
      pageAccessToken: accessToken,
      graphVersion,
      fileUrl: mediaUrl,
      description: input.caption,
    });
    return {
      externalId: video.id,
      permalinkUrl: `https://www.facebook.com/${video.id}`,
    };
  }

  const post = await createFacebookFeedPost({
    pageId: target.targetId,
    pageAccessToken: accessToken,
    graphVersion,
    message: input.caption,
    link: input.linkUrl,
  });
  const info = await fetchFacebookPostInfo({
    postId: post.id,
    pageAccessToken: accessToken,
    graphVersion,
  });
  return {
    externalId: post.id,
    permalinkUrl: info?.permalinkUrl ?? `https://www.facebook.com/${post.id}`,
  };
}

function failureFor(err: unknown): { errorCode: string; errorMessage: string } {
  if (err instanceof SocialServiceError) {
    return { errorCode: err.code, errorMessage: err.message };
  }
  if (err instanceof MetaApiError) {
    if (err.metaCode === 190 || err.metaCode === 10 || err.metaCode === 200) {
      return {
        errorCode: "PERMISSION_DENIED",
        errorMessage: `Meta denied this post — reconnect the account to grant publishing permissions. ${err.message}`,
      };
    }
    return {
      errorCode: err.metaCode ? `META_${err.metaCode}` : "META_API_ERROR",
      errorMessage: err.message,
    };
  }
  return {
    errorCode: "PUBLISH_FAILED",
    errorMessage: err instanceof Error ? err.message : "Publishing failed",
  };
}

async function failRow(rowId: string, err: unknown): Promise<void> {
  const failure = failureFor(err);
  await prisma.socialPost.update({
    where: { id: rowId },
    data: {
      status: "FAILED",
      errorCode: failure.errorCode,
      errorMessage: failure.errorMessage,
    },
  });
}

async function publishRow(opts: {
  rowId: string;
  target: ResolvedTarget;
  input: CreateSocialPostInput;
  mediaUrl: string | null;
}): Promise<SocialPostResult> {
  const { rowId, target, input, mediaUrl } = opts;
  try {
    const published =
      target.platform === "INSTAGRAM"
        ? await publishToInstagram(target, input, mediaUrl)
        : await publishToFacebook(target, input, mediaUrl);

    const publishedAt = new Date();
    await prisma.socialPost.update({
      where: { id: rowId },
      data: {
        status: "PUBLISHED",
        externalId: published.externalId,
        permalinkUrl: published.permalinkUrl ?? null,
        containerId: "containerId" in published ? published.containerId : null,
        publishedAt,
      },
    });
    return {
      platform: target.platform,
      targetId: target.targetId,
      targetName: target.targetName,
      status: "PUBLISHED",
      externalId: published.externalId,
      permalinkUrl: published.permalinkUrl,
    };
  } catch (err) {
    await failRow(rowId, err);
    const failure = failureFor(err);
    return {
      platform: target.platform,
      targetId: target.targetId,
      targetName: target.targetName,
      status: "FAILED",
      ...failure,
    };
  }
}

export async function createPosts(tenantId: string, input: CreateSocialPostInput) {
  const targets = await resolveTargets(tenantId, input);
  const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;

  const mediaUrls = new Map<SocialPlatform, string>();
  if (input.media) {
    for (const platform of new Set(targets.map((target) => target.platform))) {
      mediaUrls.set(
        platform,
        resolveMediaUrl(platform, input.media.kind as SocialMediaKind, input.media.url),
      );
    }
  }

  const batchId = randomUUID();
  const now = new Date();
  const rows = targets.map((target) => ({
    id: randomUUID(),
    tenantId,
    batchId,
    platform: target.platform,
    targetId: target.targetId,
    targetName: target.targetName,
    caption: input.caption ?? null,
    linkUrl: input.linkUrl ?? null,
    mediaKind: input.media?.kind ?? null,
    mediaUrl: input.media?.url ?? null,
    mediaThumbUrl: input.media?.thumbnailUrl ?? null,
    mediaFileId: input.media?.fileId ?? null,
    status: scheduledAt ? "SCHEDULED" : "PENDING",
    scheduledAt,
    updatedAt: now,
  }));

  await prisma.socialPost.createMany({ data: rows });

  if (scheduledAt) {
    return {
      batchId,
      scheduledAt: scheduledAt.toISOString(),
      results: targets.map(
        (target): SocialPostResult => ({
          platform: target.platform,
          targetId: target.targetId,
          targetName: target.targetName,
          status: "SCHEDULED",
        }),
      ),
    };
  }

  const results = await Promise.all(
    targets.map((target, index) =>
      publishRow({
        rowId: rows[index].id,
        target,
        input,
        mediaUrl: mediaUrls.get(target.platform) ?? null,
      }),
    ),
  );

  return { batchId, results };
}

const SCHEDULED_STATUS = "SCHEDULED";
const PUBLISHING_STATUS = "PUBLISHING";
const TICK_BATCH_LIMIT = 10;
const runningBatches = new Set<string>();

async function publishScheduledRows(
  rows: Array<{
    id: string;
    tenantId: string;
    platform: string;
    targetId: string;
    caption: string | null;
    linkUrl: string | null;
    mediaKind: string | null;
    mediaUrl: string | null;
    mediaThumbUrl: string | null;
    mediaFileId: string | null;
  }>,
): Promise<void> {
  const tenantId = rows[0]?.tenantId;
  if (!tenantId) return;
  const first = rows[0];

  const input: CreateSocialPostInput = {
    caption: first.caption ?? undefined,
    linkUrl: first.linkUrl ?? undefined,
    media:
      first.mediaUrl && first.mediaKind
        ? {
            url: first.mediaUrl,
            kind: first.mediaKind as SocialMediaKind,
            fileId: first.mediaFileId ?? undefined,
            thumbnailUrl: first.mediaThumbUrl ?? undefined,
          }
        : undefined,
    targets: rows.map((row) => ({
      platform: row.platform as SocialPlatform,
      targetId: row.targetId,
    })),
  };

  const wantsInstagram = rows.some((row) => row.platform === "INSTAGRAM");
  const wantsFacebook = rows.some((row) => row.platform === "FACEBOOK");
  const [instagramConnection, instagramAccounts, facebookPages] = await Promise.all([
    wantsInstagram
      ? prisma.instagramConnection.findUnique({
          where: { tenantId },
          select: { encryptedAccessToken: true, status: true },
        })
      : Promise.resolve(null),
    wantsInstagram
      ? prisma.instagramAccount.findMany({
          where: { tenantId, status: "ACTIVE" },
          select: { igUserId: true, username: true, name: true },
        })
      : Promise.resolve([]),
    wantsFacebook
      ? prisma.facebookPage.findMany({
          where: { tenantId, status: "ACTIVE" },
          select: { pageId: true, name: true, encryptedPageToken: true },
        })
      : Promise.resolve([]),
  ]);

  const instagramById = new Map(instagramAccounts.map((account) => [account.igUserId, account]));
  const facebookById = new Map(facebookPages.map((page) => [page.pageId, page]));

  await Promise.all(
    rows.map(async (row) => {
      const platform = row.platform as SocialPlatform;
      let target: ResolvedTarget;

      if (platform === "INSTAGRAM") {
        const account = instagramById.get(row.targetId);
        if (instagramConnection?.status !== "ACTIVE" || !account) {
          await failRow(
            row.id,
            new SocialServiceError(
              "INSTAGRAM_NOT_CONNECTED",
              "Instagram is no longer connected — reconnect it and post again",
              409,
            ),
          );
          return;
        }
        target = {
          platform: "INSTAGRAM",
          targetId: account.igUserId,
          targetName: account.username ?? account.name ?? account.igUserId,
          encryptedToken: instagramConnection.encryptedAccessToken,
        };
      } else {
        const page = facebookById.get(row.targetId);
        if (!page) {
          await failRow(
            row.id,
            new SocialServiceError(
              "UNKNOWN_TARGET",
              "This Facebook Page is no longer connected — reconnect it and post again",
              400,
            ),
          );
          return;
        }
        target = {
          platform: "FACEBOOK",
          targetId: page.pageId,
          targetName: page.name ?? page.pageId,
          encryptedToken: page.encryptedPageToken,
        };
      }

      let mediaUrl: string | null = null;
      try {
        if (row.mediaUrl && row.mediaKind) {
          mediaUrl = resolveMediaUrl(platform, row.mediaKind as SocialMediaKind, row.mediaUrl);
        }
      } catch (err) {
        await failRow(row.id, err);
        return;
      }

      await publishRow({ rowId: row.id, target, input, mediaUrl });
    }),
  );
}

/** Publishes a batch already claimed as PUBLISHING by the scheduler. */
export async function publishScheduledBatch(batchId: string): Promise<void> {
  if (runningBatches.has(batchId)) return;
  runningBatches.add(batchId);
  try {
    const rows = await prisma.socialPost.findMany({
      where: { batchId, status: PUBLISHING_STATUS },
      orderBy: { createdAt: "asc" },
    });
    if (rows.length > 0) await publishScheduledRows(rows);
  } finally {
    runningBatches.delete(batchId);
  }
}

let socialSchedulerTimer: NodeJS.Timeout | null = null;
let socialTickInFlight = false;

/** Claims due SCHEDULED batches, then publishes each one. Safe across instances. */
export async function tickScheduledSocialPosts(
  now: Date = new Date(),
): Promise<{ batches: number }> {
  if (socialTickInFlight) return { batches: 0 };
  socialTickInFlight = true;
  try {
    const due = await prisma.socialPost.findMany({
      where: { status: SCHEDULED_STATUS, scheduledAt: { lte: now } },
      select: { batchId: true },
      orderBy: { scheduledAt: "asc" },
      take: 50,
    });
    const batchIds = [...new Set(due.map((row) => row.batchId))].slice(0, TICK_BATCH_LIMIT);
    let started = 0;
    for (const batchId of batchIds) {
      // Atomic claim: only one process flips the batch out of SCHEDULED.
      const claimed = await prisma.socialPost.updateMany({
        where: { batchId, status: SCHEDULED_STATUS, scheduledAt: { lte: now } },
        data: { status: PUBLISHING_STATUS },
      });
      if (claimed.count === 0) continue;
      started += 1;
      await publishScheduledBatch(batchId);
    }
    return { batches: started };
  } finally {
    socialTickInFlight = false;
  }
}

/** In-process scheduler for the Oracle VM: ticks every 30s and catches up on boot. */
export function startSocialPostScheduler(intervalMs = 30_000): void {
  if (socialSchedulerTimer) return;
  void tickScheduledSocialPosts().catch(() => undefined);
  socialSchedulerTimer = setInterval(() => {
    void tickScheduledSocialPosts().catch(() => undefined);
  }, intervalMs);
}

export async function listPosts(
  tenantId: string,
  options: { limit?: number; platform?: string; batchId?: string } = {},
) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const platform = options.platform?.toUpperCase();
  return prisma.socialPost.findMany({
    where: {
      tenantId,
      ...(platform ? { platform } : {}),
      ...(options.batchId ? { batchId: options.batchId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}
