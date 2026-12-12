import { createHmac, randomBytes } from "node:crypto";
import { config } from "../../config/env";
import { SocialServiceError } from "./social.errors";

export type SocialPlatform = "INSTAGRAM" | "FACEBOOK";
export type SocialMediaKind = "IMAGE" | "VIDEO";

const AUTH_TTL_SECONDS = 30 * 60;

const IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const VIDEO_MIMES = new Set(["video/mp4"]);

export interface ImageKitUploadAuth {
  token: string;
  expire: number;
  signature: string;
  publicKey: string;
  urlEndpoint: string;
  folder: string;
  imageMaxBytes: number;
  videoMaxBytes: number;
}

export function imagekitConfigured(): boolean {
  return Boolean(
    config.imagekit.publicKey && config.imagekit.privateKey && config.imagekit.urlEndpoint,
  );
}

export function isAllowedSocialMime(kind: SocialMediaKind, mimeType: string): boolean {
  const normalized = mimeType.trim().toLowerCase();
  return kind === "IMAGE" ? IMAGE_MIMES.has(normalized) : VIDEO_MIMES.has(normalized);
}

/** ImageKit client-side upload auth: signature = HMAC-SHA1(token + expire, privateKey). */
export function buildUploadAuth(tenantId: string): ImageKitUploadAuth {
  if (!imagekitConfigured()) {
    throw new SocialServiceError(
      "IMAGEKIT_NOT_CONFIGURED",
      "Set IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT in the API environment",
      503,
    );
  }
  const token = randomBytes(16).toString("hex");
  const expire = Math.floor(Date.now() / 1000) + AUTH_TTL_SECONDS;
  const signature = createHmac("sha1", config.imagekit.privateKey)
    .update(`${token}${expire}`)
    .digest("hex");
  return {
    token,
    expire,
    signature,
    publicKey: config.imagekit.publicKey,
    urlEndpoint: config.imagekit.urlEndpoint,
    folder: `${config.imagekit.folder.replace(/\/+$/, "")}/${tenantId}`,
    imageMaxBytes: config.imagekit.imageMaxBytes,
    videoMaxBytes: config.imagekit.videoMaxBytes,
  };
}

/**
 * Only ImageKit-hosted media may be submitted to Meta. Instagram images are
 * forced through ImageKit's JPEG transform because Meta rejects some PNG/WebP.
 */
export function resolveMediaUrl(
  platform: SocialPlatform,
  kind: SocialMediaKind,
  rawUrl: string,
): string {
  const endpoint = config.imagekit.urlEndpoint;
  if (!endpoint) {
    throw new SocialServiceError("IMAGEKIT_NOT_CONFIGURED", "Media hosting is not configured", 503);
  }
  let parsed: URL;
  let endpointUrl: URL;
  try {
    parsed = new URL(rawUrl);
    endpointUrl = new URL(endpoint);
  } catch {
    throw new SocialServiceError("INVALID_MEDIA_URL", "Media URL is invalid", 400);
  }
  const endpointPath = endpointUrl.pathname.replace(/\/+$/, "");
  const isOnEndpoint =
    parsed.origin.toLowerCase() === endpointUrl.origin.toLowerCase() &&
    parsed.pathname.startsWith(`${endpointPath}/`);
  if (!isOnEndpoint) {
    throw new SocialServiceError(
      "INVALID_MEDIA_URL",
      "Media must be uploaded through the Social Media composer",
      400,
      { uploadedUrl: `${parsed.origin}${parsed.pathname}`, expectedEndpoint: endpoint },
    );
  }
  if (platform === "INSTAGRAM" && kind === "IMAGE") {
    parsed.searchParams.set("tr", "f-jpg");
  }
  return parsed.toString();
}
