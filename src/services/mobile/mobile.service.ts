import { prisma } from "../../config/prisma";

export interface RegisterDeviceInput {
  token: string;
  platform?: string;
  appVersion?: string;
}

export async function registerDevice(
  tenantId: string,
  userId: string,
  input: RegisterDeviceInput,
): Promise<{ id: string }> {
  const device = await prisma.mobileDevice.upsert({
    where: { token: input.token },
    create: {
      tenantId,
      userId,
      token: input.token,
      platform: input.platform ?? "android",
      appVersion: input.appVersion ?? null,
    },
    // A shared handset that logs into another workspace moves the token.
    update: {
      tenantId,
      userId,
      platform: input.platform ?? "android",
      appVersion: input.appVersion ?? null,
      lastSeenAt: new Date(),
    },
    select: { id: true },
  });
  return device;
}

export async function unregisterDevice(tenantId: string, token: string): Promise<void> {
  await prisma.mobileDevice.deleteMany({ where: { tenantId, token } });
}

export async function countDevices(tenantId: string): Promise<number> {
  return prisma.mobileDevice.count({ where: { tenantId } });
}
