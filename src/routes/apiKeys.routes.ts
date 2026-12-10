import { Router } from "express";
import {
  createApiKeyHandler,
  listApiKeysHandler,
  listApiUsageHandler,
  revokeApiKeyHandler,
  rotateApiKeyHandler,
} from "../controllers/apiKeys.controller";
import { authenticate } from "../middleware/auth";
import { requireRole } from "../middleware/requireRole";

/** Dashboard-only key management. Never mounted on the public API. */
export const apiKeysRouter = Router();

apiKeysRouter.get("/api-keys", authenticate, requireRole("OWNER", "ADMIN"), listApiKeysHandler);
apiKeysRouter.get(
  "/api-keys/usage",
  authenticate,
  requireRole("OWNER", "ADMIN"),
  listApiUsageHandler,
);
apiKeysRouter.post("/api-keys", authenticate, requireRole("OWNER", "ADMIN"), createApiKeyHandler);
apiKeysRouter.post(
  "/api-keys/:id/rotate",
  authenticate,
  requireRole("OWNER", "ADMIN"),
  rotateApiKeyHandler,
);
apiKeysRouter.delete(
  "/api-keys/:id",
  authenticate,
  requireRole("OWNER", "ADMIN"),
  revokeApiKeyHandler,
);