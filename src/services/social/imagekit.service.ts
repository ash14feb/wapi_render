import { createHmac, randomBytes } from "node:crypto";
import { config } from "../../config/env";
import { SocialServiceError } from "./social.errors";

export type SocialPlatform = "INSTAGRAM" | "FACEBOOK";
export type SocialMediaKind = "IMAGE" | "VIDEO";
export type SocialGallerySource = "AI" | "UPLOAD";

const AUTH_TTL_SECONDS = 30 * 60;
const LIST_TIMEOUT_MS = 10_000;

export const GALLERY_DEFAULT_LIMIT = 24;
export const GALLERY_MAX_LIMIT = 48;
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const ASSET_DOWNLOAD_MAX_BYTES = 20 * 1024 * 1024;

const IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const VIDEO_MIMES = new Set(["video/mp4"]);
const IMAGE_EXTENSIONS: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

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

function socialRoot(): string {
  return config.imagekit.folder.replace(/\/+$/, "");
}

export function tenantFolder(tenantId: string): string {
  return `${socialRoot()}/${tenantId}`;
}

export function brandFolder(tenantId: string): string {
  return `${tenantFolder(tenantId)}/brand`;
}

function mimeFromName(name: string): string | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTENSIONS[ext] ?? null;
}

function withTransform(rawUrl: string, transform: string): string {
  try {
    const url = new URL(rawUrl);
    url.searchParams.set("tr", transform);
    return url.toString();
  } catch {
    return rawUrl;
  }
}

/** Returns the parsed URL only when it lives under the configured ImageKit endpoint. */
function parseImageKitUrl(rawUrl: string): URL | null {
  const endpoint = config.imagekit.urlEndpoint;
  if (!endpoint) return null;
  try {
    const parsed = new URL(rawUrl);
    const endpointUrl = new URL(endpoint);
    const endpointPath = endpointUrl.pathname.replace(/\/+$/, "");
    const isOnEndpoint =
      parsed.origin.toLowerCase() === endpointUrl.origin.toLowerCase() &&
      parsed.pathname.startsWith(`${endpointPath}/`);
    return isOnEndpoint ? parsed : null;
  } catch {
    return null;
  }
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
    folder: tenantFolder(tenantId),
    imageMaxBytes: config.imagekit.imageMaxBytes,
    videoMaxBytes: config.imagekit.videoMaxBytes,
  };
}

export interface ImageKitServerUploadResult {
  url: string;
  fileId: string | null;
  size: number | null;
}

async function uploadToImageKit(opts: {
  folder: string;
  data: Buffer;
  mimeType: string;
  fileName: string;
  uniqueFileName: boolean;
}): Promise<ImageKitServerUploadResult> {
  if (!imagekitConfigured()) {
    throw new SocialServiceError(
      "IMAGEKIT_NOT_CONFIGURED",
      "Set IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT in the API environment",
      503,
    );
  }
  const form = new FormData();
  form.append("fileName", opts.fileName);
  form.append("folder", opts.folder);
  form.append("useUniqueFileName", opts.uniqueFileName ? "true" : "false");
  // ImageKit expects the file part last in the multipart request.
  form.append("file", new Blob([new Uint8Array(opts.data)], { type: opts.mimeType }), opts.fileName);

  const authorization = Buffer.from(`${config.imagekit.privateKey}:`).toString("base64");
  let res: Response;
  try {
    res = await fetch("https://upload.imagekit.io/api/v1/files/upload", {
      method: "POST",
      headers: { Authorization: `Basic ${authorization}` },
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new SocialServiceError(
      "IMAGE_UPLOAD_FAILED",
      err instanceof Error ? `ImageKit upload failed: ${err.message}` : "ImageKit upload failed",
      502,
    );
  }

  const json = (await res.json().catch(() => null)) as
    | { url?: string; fileId?: string; size?: number; message?: string; error?: { message?: string } }
    | null;
  if (!res.ok || !json?.url) {
    throw new SocialServiceError(
      "IMAGE_UPLOAD_FAILED",
      json?.error?.message ?? json?.message ?? `ImageKit upload failed (HTTP ${res.status})`,
      502,
    );
  }
  return { url: json.url, fileId: json.fileId ?? null, size: json.size ?? null };
}

/** Server-side upload used for AI-generated images that must be CDN-hosted for Meta. */
export function uploadSocialImage(opts: {
  tenantId: string;
  data: Buffer;
  mimeType: string;
  fileName: string;
}): Promise<ImageKitServerUploadResult> {
  return uploadToImageKit({
    folder: tenantFolder(opts.tenantId),
    data: opts.data,
    mimeType: opts.mimeType,
    fileName: opts.fileName,
    uniqueFileName: false,
  });
}

export interface SocialBrandLogo {
  url: string;
  fileId: string | null;
  name: string;
  createdAt: string | null;
}

export async function uploadBrandLogo(opts: {
  tenantId: string;
  data: Buffer;
  mimeType: string;
}): Promise<SocialBrandLogo> {
  const extension = MIME_EXTENSIONS[opts.mimeType.toLowerCase()] ?? "png";
  const fileName = `logo-${Date.now()}.${extension}`;
  const upload = await uploadToImageKit({
    folder: brandFolder(opts.tenantId),
    data: opts.data,
    mimeType: opts.mimeType,
    fileName,
    uniqueFileName: false,
  });
  return {
    url: upload.url,
    fileId: upload.fileId,
    name: fileName,
    createdAt: new Date().toISOString(),
  };
}

export interface ImageKitFile {
  fileId: string;
  name: string;
  url: string;
  thumbnailUrl?: string;
  filePath?: string;
  folderPath?: string;
  fileType?: string;
  type?: "file" | "folder";
  size?: number;
  createdAt?: string;
  isPrivateFile?: boolean;
}

/** ImageKit's filePath includes the file name; derive the folder that directly contains it. */
function parentFolderOf(file: ImageKitFile): string {
  const folderPath = (file.folderPath ?? "").replace(/\/+$/, "");
  if (folderPath) return folderPath;
  const filePath = (file.filePath ?? "").replace(/\/+$/, "");
  const slash = filePath.lastIndexOf("/");
  return slash <= 0 ? "/" : filePath.slice(0, slash);
}

async function listImageKitFolder(
  folder: string,
  opts: { skip: number; limit: number; sort?: string },
): Promise<ImageKitFile[]> {
  if (!imagekitConfigured()) {
    throw new SocialServiceError(
      "IMAGEKIT_NOT_CONFIGURED",
      "Set IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT in the API environment",
      503,
    );
  }
  const url = new URL("https://api.imagekit.io/v1/files");
  url.searchParams.set("path", folder);
  url.searchParams.set("sort", opts.sort ?? "DESC_CREATED");
  url.searchParams.set("skip", String(opts.skip));
  url.searchParams.set("limit", String(opts.limit));

  const authorization = Buffer.from(`${config.imagekit.privateKey}:`).toString("base64");
  let res: Response;
  let json: unknown = null;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Basic ${authorization}` },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    json = await res.json().catch(() => null);
  } catch (err) {
    throw new SocialServiceError(
      "IMAGEKIT_LIST_FAILED",
      err instanceof Error ? `ImageKit listing failed: ${err.message}` : "ImageKit listing failed",
      502,
    );
  }
  // A missing folder simply has no uploads yet.
  if (res.status === 404) return [];
  if (!res.ok) {
    const message =
      json && typeof json === "object" && typeof (json as { message?: unknown }).message === "string"
        ? (json as { message: string }).message
        : `ImageKit listing failed (HTTP ${res.status})`;
    throw new SocialServiceError("IMAGEKIT_LIST_FAILED", message, 502);
  }
  if (!Array.isArray(json)) {
    throw new SocialServiceError("IMAGEKIT_LIST_FAILED", "ImageKit returned an unexpected response", 502);
  }
  return json as ImageKitFile[];
}

export interface SocialGalleryItem {
  url: string;
  thumbnailUrl: string;
  fileId: string;
  name: string;
  mimeType: string;
  size: number | null;
  createdAt: string | null;
  source: SocialGallerySource;
}

export interface SocialGalleryPage {
  items: SocialGalleryItem[];
  hasMore: boolean;
  nextSkip: number | null;
}

/** Lists the tenant's upload folder: composer uploads plus AI images, newest first. */
export async function listSocialGallery(
  tenantId: string,
  opts?: { skip?: number; limit?: number },
): Promise<SocialGalleryPage> {
  const folder = tenantFolder(tenantId);
  const skip = Math.max(0, Math.trunc(opts?.skip ?? 0));
  const limit = Math.min(
    Math.max(Math.trunc(opts?.limit ?? GALLERY_DEFAULT_LIMIT), 1),
    GALLERY_MAX_LIMIT,
  );
  const files = await listImageKitFolder(folder, { skip, limit: limit + 1 });
  const normalizedFolder = folder.replace(/\/+$/, "");

  const images = files.filter(
    (file) =>
      (file.type ?? "file") === "file" &&
      !file.isPrivateFile &&
      parentFolderOf(file) === normalizedFolder &&
      mimeFromName(file.name) !== null,
  );
  const items: SocialGalleryItem[] = images.slice(0, limit).map((file) => ({
    url: file.url,
    thumbnailUrl: withTransform(file.url, "w-400,h-400,fo-auto"),
    fileId: file.fileId,
    name: file.name,
    mimeType: mimeFromName(file.name) ?? "image/jpeg",
    size: file.size ?? null,
    createdAt: file.createdAt ?? null,
    source: file.name.startsWith("ai-") ? "AI" : "UPLOAD",
  }));

  // Pagination counts raw folder rows so skipped videos/folders stay consistent.
  const hasMore = files.length > limit;
  return { items, hasMore, nextSkip: hasMore ? skip + limit : null };
}

export async function getBrandLogo(tenantId: string): Promise<SocialBrandLogo | null> {
  const files = await listImageKitFolder(brandFolder(tenantId), {
    skip: 0,
    limit: 1,
    sort: "DESC_CREATED",
  });
  const file = files.find((item) => (item.type ?? "file") === "file" && mimeFromName(item.name));
  if (!file) return null;
  return {
    url: file.url,
    fileId: file.fileId ?? null,
    name: file.name,
    createdAt: file.createdAt ?? null,
  };
}

export interface DownloadedImageKitAsset {
  buffer: Buffer;
  mimeType: string;
}

/** Fetches an ImageKit asset server-side (e.g. the logo for an image edit), endpoint-locked. */
export async function downloadImageKitAsset(
  rawUrl: string,
  opts?: { maxBytes?: number },
): Promise<DownloadedImageKitAsset> {
  const parsed = parseImageKitUrl(rawUrl);
  if (!parsed) {
    throw new SocialServiceError(
      "INVALID_MEDIA_URL",
      "Only media hosted on the configured ImageKit endpoint can be used",
      400,
    );
  }
  const maxBytes = opts?.maxBytes ?? ASSET_DOWNLOAD_MAX_BYTES;
  let res: Response;
  try {
    res = await fetch(parsed, { signal: AbortSignal.timeout(8_000) });
  } catch (err) {
    throw new SocialServiceError(
      "LOGO_DOWNLOAD_FAILED",
      err instanceof Error ? `Could not download the logo: ${err.message}` : "Could not download the logo",
      502,
    );
  }
  if (!res.ok) {
    throw new SocialServiceError(
      "LOGO_DOWNLOAD_FAILED",
      `Could not download the logo (HTTP ${res.status})`,
      502,
    );
  }
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!contentType.startsWith("image/")) {
    throw new SocialServiceError("LOGO_DOWNLOAD_FAILED", "The logo is not an image", 502);
  }
  const declaredLength = Number(res.headers.get("content-length") ?? 0);
  if (declaredLength > maxBytes) {
    throw new SocialServiceError("LOGO_DOWNLOAD_FAILED", "The logo is too large", 502);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0) {
    throw new SocialServiceError("LOGO_DOWNLOAD_FAILED", "The logo file is empty", 502);
  }
  if (buffer.length > maxBytes) {
    throw new SocialServiceError("LOGO_DOWNLOAD_FAILED", "The logo is too large", 502);
  }
  return { buffer, mimeType: contentType };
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
  if (!config.imagekit.urlEndpoint) {
    throw new SocialServiceError("IMAGEKIT_NOT_CONFIGURED", "Media hosting is not configured", 503);
  }
  const parsed = parseImageKitUrl(rawUrl);
  if (!parsed) {
    let uploadedUrl = "";
    try {
      const candidate = new URL(rawUrl);
      uploadedUrl = `${candidate.origin}${candidate.pathname}`;
    } catch {
      throw new SocialServiceError("INVALID_MEDIA_URL", "Media URL is invalid", 400);
    }
    throw new SocialServiceError(
      "INVALID_MEDIA_URL",
      "Media must be uploaded through the Social Media composer",
      400,
      { uploadedUrl, expectedEndpoint: config.imagekit.urlEndpoint },
    );
  }
  if (platform === "INSTAGRAM" && kind === "IMAGE") {
    parsed.searchParams.set("tr", "f-jpg");
  }
  return parsed.toString();
}
