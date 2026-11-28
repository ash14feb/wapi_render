import { prisma } from "../../config/prisma";
import { encryptToken } from "../../utils/crypto";
import {
  GoogleApiError,
  accessTokenFor,
  clearAccessTokenCache,
  listAccounts,
  listLocations,
} from "./google.client";

/** Persist GBP connections in Tenant-scoped table. Falls back gracefully pre-migration. */
async function tableExists(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1 FROM google_business_connections LIMIT 1`;
    return true;
  } catch {
    return false;
  }
}

export async function getConnection(tenantId: string) {
  if (!(await tableExists())) return null;
  return prisma.googleBusinessConnection.findUnique({ where: { tenantId } });
}

export async function saveConnection(
  tenantId: string,
  data: { googleEmail: string | null; refreshToken: string; scopes: string | null },
) {
  if (!(await tableExists())) return { tenantId, googleEmail: data.googleEmail, status: "ACTIVE" };
  clearAccessTokenCache(tenantId);
  const encryptedRefreshToken = encryptToken(data.refreshToken);
  return prisma.googleBusinessConnection.upsert({
    where: { tenantId },
    update: {
      googleEmail: data.googleEmail,
      encryptedRefreshToken,
      scopes: data.scopes,
      status: "ACTIVE",
    },
    create: {
      tenantId,
      googleEmail: data.googleEmail,
      encryptedRefreshToken,
      scopes: data.scopes,
      status: "ACTIVE",
    },
  });
}

export async function disconnect(tenantId: string): Promise<void> {
  clearAccessTokenCache(tenantId);
  if (!(await tableExists())) return;
  await prisma.googleBusinessConnection.updateMany({ where: { tenantId }, data: { status: "DISCONNECTED" } });
}

export async function accessTokenForTenant(tenantId: string): Promise<string> {
  const conn = await getConnection(tenantId);
  if (!conn || conn.status !== "ACTIVE") {
    throw new GoogleApiError("Google Business Profile is not connected", 409, "GOOGLE_NOT_CONNECTED");
  }
  return accessTokenFor(tenantId, conn.encryptedRefreshToken);
}

export interface LocationSyncResult {
  accounts: number;
  locations: number;
}

/** Pulls all accounts + their locations and upserts the local cache. */
export async function syncLocations(tenantId: string): Promise<LocationSyncResult> {
  const accessToken = await accessTokenForTenant(tenantId);
  const accounts = await listAccounts(accessToken);
  const seen: string[] = [];
  const now = new Date();

  for (const account of accounts.slice(0, 20)) {
    let locations;
    try {
      locations = await listLocations(accessToken, account.name);
    } catch (err) {
      // Group/user-group accounts cannot be listed this way; skip instead of failing the sync.
      if (err instanceof GoogleApiError && err.status === 403) continue;
      throw err;
    }
    for (const loc of locations) {
      // Business Information returns `locations/{id}`, but the Reviews v4 API
      // requires the full `accounts/{accountId}/locations/{id}` parent.
      const locationName = loc.name.startsWith("accounts/") ? loc.name : `${account.name}/${loc.name}`;
      const fields = {
        accountName: account.name,
        title: loc.title ?? locationName,
        addressJson: loc.storefrontAddress ? JSON.stringify(loc.storefrontAddress) : null,
        phone: loc.phoneNumbers?.primaryPhone ?? null,
        websiteUri: loc.websiteUri ?? null,
        placeId: loc.metadata?.placeId ?? null,
        mapsUri: loc.metadata?.mapsUri ?? null,
        status: "ACTIVE",
        lastSyncedAt: now,
      };
      await prisma.googleBusinessLocation.upsert({
        where: { tenantId_locationName: { tenantId, locationName } },
        update: fields,
        create: { tenantId, locationName, ...fields },
      });
      seen.push(locationName);
    }
  }

  if (seen.length > 0) {
    await prisma.googleBusinessLocation.updateMany({
      where: { tenantId, status: "ACTIVE", locationName: { notIn: seen } },
      data: { status: "DISCONNECTED" },
    });
  }
  await prisma.googleBusinessConnection.updateMany({ where: { tenantId }, data: { lastSyncedAt: now } });

  return { accounts: accounts.length, locations: seen.length };
}
