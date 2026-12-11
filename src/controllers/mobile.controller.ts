import type { Request, Response } from "express";
import { z } from "zod";
import { countDevices, registerDevice, unregisterDevice } from "../services/mobile/mobile.service";
import { pushEnabled } from "../services/mobile/push.service";
import { sendError, sendSuccess } from "../utils/response";

const registerSchema = z.object({
  token: z.string().trim().min(10).max(512),
  platform: z.enum(["android", "ios"]).optional(),
  appVersion: z.string().trim().max(32).optional(),
});

const unregisterSchema = z.object({ token: z.string().trim().min(1).max(512) });

function auth(req: Request, res: Response): req is Request & { auth: NonNullable<Request["auth"]> } {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return false;
  }
  return true;
}

/** POST /api/v1/mobile/devices — register (or refresh) this handset's FCM token. */
export async function mobileRegisterDeviceHandler(req: Request, res: Response): Promise<void> {
  if (!auth(req, res)) return;
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  const device = await registerDevice(req.auth.tenantId, req.auth.userId, parsed.data);
  sendSuccess(res, { id: device.id, pushEnabled: pushEnabled() }, 201);
}

/** DELETE /api/v1/mobile/devices — stop pushing to this handset (logout). */
export async function mobileUnregisterDeviceHandler(req: Request, res: Response): Promise<void> {
  if (!auth(req, res)) return;
  const parsed = unregisterSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  await unregisterDevice(req.auth.tenantId, parsed.data.token);
  sendSuccess(res, { removed: true });
}

/** GET /api/v1/mobile/devices — diagnostics for the settings screen. */
export async function mobileDevicesHandler(req: Request, res: Response): Promise<void> {
  if (!auth(req, res)) return;
  const count = await countDevices(req.auth.tenantId);
  sendSuccess(res, { count, pushEnabled: pushEnabled() });
}
