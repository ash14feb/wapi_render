import type { Request, Response } from "express";
import { prisma } from "../config/prisma";
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
  rotateApiKey,
} from "../services/api-keys/api-key.service";
import { listApiUsage } from "../services/api-keys/api-usage.service";
import { createApiKeySchema } from "../validators/apiKeys.validator";
import { sendError, sendSuccess } from "../utils/response";

function audit(
  tenantId: string,
  userId: string,
  action: string,
  entityId: string,
  metadata: Record<string, unknown>,
): void {
  void prisma.auditLog
    .create({
      data: {
        tenantId,
        userId,
        action,
        entityType: "ApiKey",
        entityId,
        metadataJson: JSON.stringify(metadata),
      },
    })
    .catch(() => undefined);
}

/** GET /api/v1/api-keys — hashes are never returned. */
export async function listApiKeysHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    sendSuccess(res, { items: await listApiKeys(req.auth.tenantId) });
  } catch {
    sendError(res, "API_KEYS_FAILED", "Unable to list API keys", 500);
  }
}

/** GET /api/v1/api-keys/usage — metadata-only log of public API calls. */
export async function listApiUsageHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const rawLimit = Number(req.query.limit);
  const rawStatus = Number(req.query.status);
  try {
    const page = await listApiUsage(req.auth.tenantId, {
      limit: Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined,
      cursor: typeof req.query.cursor === "string" && req.query.cursor ? req.query.cursor : undefined,
      keyId: typeof req.query.keyId === "string" && req.query.keyId ? req.query.keyId : undefined,
      status: Number.isFinite(rawStatus) && rawStatus > 0 ? rawStatus : undefined,
    });
    sendSuccess(res, page);
  } catch {
    sendError(res, "API_USAGE_FAILED", "Unable to load API usage", 500);
  }
}

/** POST /api/v1/api-keys — plaintext key is returned exactly once. */
export async function createApiKeyHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  const parsed = createApiKeySchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "VALIDATION_ERROR", "Invalid request body", 400, parsed.error.flatten());
    return;
  }
  try {
    const result = await createApiKey(req.auth.tenantId, req.auth.userId, {
      name: parsed.data.name,
      scopes: parsed.data.scopes,
      environment: parsed.data.environment,
      expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
    });
    audit(req.auth.tenantId, req.auth.userId, "api_key.created", result.apiKey.id, {
      name: result.apiKey.name,
      scopes: result.apiKey.scopes,
      environment: result.apiKey.environment,
    });
    sendSuccess(res, result, 201);
  } catch {
    sendError(res, "API_KEY_CREATE_FAILED", "Unable to create API key", 500);
  }
}

/** POST /api/v1/api-keys/:id/rotate — revokes the old key, returns a new one. */
export async function rotateApiKeyHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    const result = await rotateApiKey(req.auth.tenantId, req.params.id, req.auth.userId);
    if (!result) {
      sendError(res, "API_KEY_NOT_FOUND", "API key not found or already revoked", 404);
      return;
    }
    audit(req.auth.tenantId, req.auth.userId, "api_key.rotated", result.apiKey.id, {
      name: result.apiKey.name,
    });
    sendSuccess(res, result, 201);
  } catch {
    sendError(res, "API_KEY_ROTATE_FAILED", "Unable to rotate API key", 500);
  }
}

/** DELETE /api/v1/api-keys/:id — revokes the key (idempotent). */
export async function revokeApiKeyHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    return;
  }
  try {
    const result = await revokeApiKey(req.auth.tenantId, req.params.id);
    if (!result) {
      sendError(res, "API_KEY_NOT_FOUND", "API key not found", 404);
      return;
    }
    audit(req.auth.tenantId, req.auth.userId, "api_key.revoked", result.id, {
      name: result.name,
    });
    sendSuccess(res, { apiKey: result });
  } catch {
    sendError(res, "API_KEY_REVOKE_FAILED", "Unable to revoke API key", 500);
  }
}