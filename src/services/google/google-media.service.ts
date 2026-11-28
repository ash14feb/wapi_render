import { prisma } from "../../config/prisma";
import {
  GoogleApiError,
  createMedia,
  deleteMedia,
  listMedia,
  type GoogleMediaItem,
} from "./google.client";
import { accessTokenForTenant } from "./google.service";

/** Media lives live in Google's API (no local cache), but the location must belong to the tenant. */
async function requireLocation(tenantId: string, locationName: string): Promise<void> {
  const loc = await prisma.googleBusinessLocation.findFirst({
    where: { tenantId, locationName, status: "ACTIVE" },
    select: { id: true },
  });
  if (!loc) {
    throw new GoogleApiError("Location not found in this workspace — sync locations first", 404, "GOOGLE_LOCATION_NOT_FOUND");
  }
}

export async function listPhotos(tenantId: string, locationName: string): Promise<GoogleMediaItem[]> {
  await requireLocation(tenantId, locationName);
  return listMedia(await accessTokenForTenant(tenantId), locationName);
}

export async function addPhoto(
  tenantId: string,
  locationName: string,
  sourceUrl: string,
  category: string,
): Promise<GoogleMediaItem> {
  await requireLocation(tenantId, locationName);
  return createMedia(await accessTokenForTenant(tenantId), locationName, sourceUrl, category);
}

export async function removePhoto(tenantId: string, locationName: string, mediaName: string): Promise<void> {
  await requireLocation(tenantId, locationName);
  // Prevent deleting media outside the selected location (or outside accounts entirely).
  if (!mediaName.startsWith(`${locationName}/media/`)) {
    throw new GoogleApiError("This photo does not belong to the selected location", 400, "GOOGLE_MEDIA_INVALID_NAME");
  }
  await deleteMedia(await accessTokenForTenant(tenantId), mediaName);
}
