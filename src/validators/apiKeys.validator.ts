import { z } from "zod";
import { API_KEY_SCOPES } from "../services/api-keys/api-key.service";

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1),
  environment: z.enum(["live", "test"]).optional(),
  expiresAt: z.string().datetime().optional(),
});

export type CreateApiKeyBody = z.infer<typeof createApiKeySchema>;