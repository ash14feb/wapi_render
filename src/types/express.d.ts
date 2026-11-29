import type { ApiKeyPrincipal } from "../services/api-keys/api-key.service";

export interface AuthContext {
  userId: string;
  tenantId: string;
  role?: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      apiKey?: ApiKeyPrincipal;
    }
  }
}

export {};
