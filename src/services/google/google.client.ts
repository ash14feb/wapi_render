import { config } from "../../config/env";
import { decryptToken } from "../../utils/crypto";
import { GOOGLE_TOKEN_ENDPOINT } from "../../utils/google";

const ACCOUNTS_BASE = "https://mybusinessaccountmanagement.googleapis.com/v1";
const LOCATIONS_BASE = "https://mybusinessbusinessinformation.googleapis.com/v1";
const GBP_V4_BASE = "https://mybusiness.googleapis.com/v4";
const LOCATION_READ_MASK = "name,title,storefrontAddress,phoneNumbers,websiteUri,metadata";

export class GoogleApiError extends Error {
  constructor(
    message: string,
    public readonly status = 502,
    public readonly code = "GOOGLE_API_ERROR",
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

export interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
}

export interface GoogleAccount {
  name: string; // "accounts/{accountId}"
  accountName?: string;
  type?: string;
  role?: string;
}

export interface GoogleLocation {
  name: string; // "locations/{locationId}" (account prefix must be added for Reviews API)
  title?: string;
  storefrontAddress?: Record<string, unknown>;
  phoneNumbers?: { primaryPhone?: string };
  websiteUri?: string;
  metadata?: { placeId?: string; mapsUri?: string };
}

export interface GoogleReview {
  reviewId: string;
  starRating?: string; // ONE..FIVE
  comment?: string;
  createTime?: string;
  updateTime?: string;
  reviewer?: { displayName?: string; profilePhotoUrl?: string };
  reviewReply?: { comment?: string; updateTime?: string };
}

export interface GoogleReviewList {
  reviews?: GoogleReview[];
  nextPageToken?: string;
  totalReviewCount?: number;
  averageRating?: number;
}

export interface GoogleMediaItem {
  name: string; // "accounts/{a}/locations/{l}/media/{id}"
  mediaFormat?: string; // PHOTO | VIDEO
  locationAssociation?: { category?: string };
  googleUrl?: string;
  thumbnailUrl?: string;
  sourceUrl?: string;
  dimensions?: { widthPx?: number; heightPx?: number };
  createTime?: string;
}

export interface GoogleMediaList {
  mediaItems?: GoogleMediaItem[];
  totalMediaItemCount?: number;
  nextPageToken?: string;
}

interface TokenErrorBody {
  error?: string;
  error_description?: string;
}

interface GoogleErrorBody {
  error?: { message?: string; status?: string };
}

const accessTokenCache = new Map<string, { token: string; expiresAt: number }>();

async function postToken(body: Record<string, string>): Promise<GoogleTokenResponse> {
  const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
  const json = (await res.json().catch(() => ({}))) as GoogleTokenResponse & TokenErrorBody;
  if (!res.ok) {
    const detail = json.error_description || json.error || `HTTP ${res.status}`;
    throw new GoogleApiError(`Google OAuth error: ${detail}`, res.status, "GOOGLE_OAUTH_ERROR");
  }
  return json;
}

export async function exchangeCode(code: string): Promise<GoogleTokenResponse> {
  return postToken({
    grant_type: "authorization_code",
    code,
    client_id: config.google.clientId,
    client_secret: config.google.clientSecret,
    redirect_uri: config.google.redirectUri,
  });
}

/** Returns a cached short-lived access token, refreshing it when near expiry. */
export async function accessTokenFor(tenantId: string, encryptedRefreshToken: string): Promise<string> {
  const cached = accessTokenCache.get(tenantId);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  let tokens: GoogleTokenResponse;
  try {
    tokens = await postToken({
      grant_type: "refresh_token",
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      refresh_token: decryptToken(encryptedRefreshToken),
    });
  } catch (err) {
    accessTokenCache.delete(tenantId);
    if (err instanceof GoogleApiError && (err.status === 400 || err.status === 401)) {
      throw new GoogleApiError(
        "Google authorization expired or was revoked — reconnect Google Business Profile",
        409,
        "GOOGLE_RECONNECT_REQUIRED",
      );
    }
    throw err;
  }

  accessTokenCache.set(tenantId, {
    token: tokens.access_token,
    expiresAt: Date.now() + tokens.expires_in * 1000,
  });
  return tokens.access_token;
}

export function clearAccessTokenCache(tenantId: string): void {
  accessTokenCache.delete(tenantId);
}

async function parseJson<T>(res: Response): Promise<T> {
  const json = (await res.json().catch(() => ({}))) as T & GoogleErrorBody;
  if (!res.ok) {
    throw new GoogleApiError(json.error?.message ?? `Google API error (${res.status})`, res.status);
  }
  return json;
}

async function googleGet<T>(accessToken: string, url: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  return parseJson<T>(res);
}

async function googlePut<T>(accessToken: string, url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "PUT",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJson<T>(res);
}

async function googlePost<T>(accessToken: string, url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJson<T>(res);
}

async function googleDelete(accessToken: string, url: string): Promise<void> {
  const res = await fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as GoogleErrorBody;
    throw new GoogleApiError(json.error?.message ?? `Google API error (${res.status})`, res.status);
  }
}

export async function listAccounts(accessToken: string): Promise<GoogleAccount[]> {
  const accounts: GoogleAccount[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ pageSize: "20" });
    if (pageToken) qs.set("pageToken", pageToken);
    const res = await googleGet<{ accounts?: GoogleAccount[]; nextPageToken?: string }>(
      accessToken,
      `${ACCOUNTS_BASE}/accounts?${qs.toString()}`,
    );
    accounts.push(...(res.accounts ?? []));
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return accounts;
}

export async function listLocations(accessToken: string, accountName: string): Promise<GoogleLocation[]> {
  const locations: GoogleLocation[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ readMask: LOCATION_READ_MASK, pageSize: "100" });
    if (pageToken) qs.set("pageToken", pageToken);
    const res = await googleGet<{ locations?: GoogleLocation[]; nextPageToken?: string }>(
      accessToken,
      `${LOCATIONS_BASE}/${accountName}/locations?${qs.toString()}`,
    );
    locations.push(...(res.locations ?? []));
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return locations;
}

export async function listReviews(
  accessToken: string,
  locationName: string,
  pageToken?: string,
): Promise<GoogleReviewList> {
  const qs = new URLSearchParams({ pageSize: "50" });
  if (pageToken) qs.set("pageToken", pageToken);
  return googleGet<GoogleReviewList>(accessToken, `${GBP_V4_BASE}/${locationName}/reviews?${qs.toString()}`);
}

export async function replyToReview(
  accessToken: string,
  locationName: string,
  reviewId: string,
  comment: string,
): Promise<{ comment?: string; updateTime?: string }> {
  return googlePut<{ comment?: string; updateTime?: string }>(
    accessToken,
    `${GBP_V4_BASE}/${locationName}/reviews/${encodeURIComponent(reviewId)}/reply`,
    { comment },
  );
}

export async function listMedia(accessToken: string, locationName: string): Promise<GoogleMediaItem[]> {
  const media: GoogleMediaItem[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const qs = new URLSearchParams({ pageSize: "100" });
    if (pageToken) qs.set("pageToken", pageToken);
    const res = await googleGet<GoogleMediaList>(
      accessToken,
      `${GBP_V4_BASE}/${locationName}/media?${qs.toString()}`,
    );
    media.push(...(res.mediaItems ?? []));
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return media;
}

/** Google fetches the image itself, so sourceUrl must be publicly reachable over HTTPS. */
export async function createMedia(
  accessToken: string,
  locationName: string,
  sourceUrl: string,
  category: string,
): Promise<GoogleMediaItem> {
  return googlePost<GoogleMediaItem>(accessToken, `${GBP_V4_BASE}/${locationName}/media`, {
    mediaFormat: "PHOTO",
    locationAssociation: { category },
    sourceUrl,
  });
}

/** mediaName is the full resource name returned by the Media API. */
export async function deleteMedia(accessToken: string, mediaName: string): Promise<void> {
  await googleDelete(accessToken, `${GBP_V4_BASE}/${mediaName}`);
}
