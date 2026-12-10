import type { Request, Response } from "express";
import { sendError, sendSuccess } from "../utils/response";
import {
  StoreInviteServiceError,
  createStoreInvite,
  deleteStoreInvite,
  getPublicStoreInvite,
  listInviteContacts,
  listStoreInvites,
  submitInviteContact,
} from "../services/store-invites/store-invite.service";
import { createStoreInviteSchema, inviteContactSchema } from "../validators/storeInvite.validator";

function tenantId(req: Request): string | null {
  return req.auth?.tenantId ?? null;
}

function fail(res: Response, err: unknown): void {
  if (err instanceof StoreInviteServiceError) {
    sendError(res, err.code, err.message, err.status);
    return;
  }
  sendError(res, "STORE_INVITE_ERROR", err instanceof Error ? err.message : "Store invite error", 500);
}

/** GET /api/v1/store-invites (auth) */
export async function listStoreInvitesHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Authentication required", 401); return; }
  try {
    sendSuccess(res, { invites: await listStoreInvites(tid) });
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/store-invites (auth) */
export async function createStoreInviteHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Authentication required", 401); return; }
  const parsed = createStoreInviteSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    sendSuccess(res, await createStoreInvite(tid, parsed.data), 201);
  } catch (err) {
    fail(res, err);
  }
}

/** DELETE /api/v1/store-invites/:id (auth) */
export async function deleteStoreInviteHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Authentication required", 401); return; }
  try {
    await deleteStoreInvite(tid, req.params.id);
    sendSuccess(res, { deleted: true });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/store-invites/contacts?inviteId= (auth) */
export async function listInviteContactsHandler(req: Request, res: Response): Promise<void> {
  const tid = tenantId(req);
  if (!tid) { sendError(res, "UNAUTHORIZED", "Authentication required", 401); return; }
  try {
    const inviteId = typeof req.query.inviteId === "string" && req.query.inviteId ? req.query.inviteId : undefined;
    sendSuccess(res, { contacts: await listInviteContacts(tid, inviteId) });
  } catch (err) {
    fail(res, err);
  }
}

/** GET /api/v1/public/store-invites/:slug — anonymous, for the QR landing form. */
export async function publicStoreInviteHandler(req: Request, res: Response): Promise<void> {
  try {
    sendSuccess(res, await getPublicStoreInvite(req.params.slug));
  } catch (err) {
    fail(res, err);
  }
}

/** POST /api/v1/public/store-invites/:slug/contacts — anonymous form submit. */
export async function submitInviteContactHandler(req: Request, res: Response): Promise<void> {
  const parsed = inviteContactSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    const result = await submitInviteContact(req.params.slug, parsed.data);
    sendSuccess(res, result, 201);
  } catch (err) {
    fail(res, err);
  }
}
