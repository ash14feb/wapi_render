import dotenv from "dotenv";

dotenv.config();

function requireEnv(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const resolvedApiUrl = (process.env.API_URL || "").trim().replace(/\/+$/, "") || "http://localhost:5000";

export const config = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 5000),
  frontendUrl: (process.env.FRONTEND_URL || "").trim() || "http://localhost:5173",
  apiUrl: resolvedApiUrl,
  databaseUrl: process.env.DATABASE_URL ?? "",
  jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? "",
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET ?? "",
  encryptionKey: process.env.ENCRYPTION_KEY ?? "",
  meta: {
    appId: process.env.META_APP_ID ?? "",
    appSecret: process.env.META_APP_SECRET ?? "",
    graphVersion: process.env.META_GRAPH_VERSION ?? "v21.0",
    webhookVerifyToken: process.env.META_WEBHOOK_VERIFY_TOKEN ?? "",
    systemUserAccessToken: process.env.META_SYSTEM_USER_ACCESS_TOKEN ?? "",
    configId: process.env.META_CONFIG_ID ?? "",
    redirectUri: process.env.META_REDIRECT_URI ?? "",
    /** Login configuration id from "API setup with Unified login" (not the WhatsApp one). */
    instagramConfigId: process.env.INSTAGRAM_CONFIG_ID ?? "",
    instagramRedirectUri:
      (process.env.INSTAGRAM_REDIRECT_URI || "").trim() ||
      `${resolvedApiUrl}/api/v1/integrations/instagram/callback`,
    instagramGraphVersion: process.env.INSTAGRAM_GRAPH_VERSION ?? "v27.0",
    /** Login configuration id for the Messenger (Facebook Pages) use case. */
    facebookConfigId: process.env.FACEBOOK_CONFIG_ID ?? "",
    facebookRedirectUri:
      (process.env.FACEBOOK_REDIRECT_URI || "").trim() ||
      `${resolvedApiUrl}/api/v1/integrations/facebook/callback`,
    facebookGraphVersion:
      process.env.FACEBOOK_GRAPH_VERSION ?? process.env.INSTAGRAM_GRAPH_VERSION ?? "v27.0",
  },
  imagekit: {
    publicKey: process.env.IMAGEKIT_PUBLIC_KEY ?? "",
    privateKey: process.env.IMAGEKIT_PRIVATE_KEY ?? "",
    urlEndpoint: (process.env.IMAGEKIT_URL_ENDPOINT || "").trim().replace(/\/+$/, ""),
    folder: process.env.IMAGEKIT_FOLDER ?? "/social",
    imageMaxBytes: Number(process.env.SOCIAL_IMAGE_MAX_BYTES ?? 10 * 1024 * 1024),
    videoMaxBytes: Number(process.env.SOCIAL_VIDEO_MAX_BYTES ?? 100 * 1024 * 1024),
  },
  shopify: {
    apiKey: process.env.SHOPIFY_API_KEY ?? "",
    apiSecret: process.env.SHOPIFY_API_SECRET ?? "",
    scopes: process.env.SHOPIFY_SCOPES ?? "read_orders,read_customers,read_checkouts,read_fulfillments",
    appUrl: process.env.SHOPIFY_APP_URL ?? "",
    webhookSecret: process.env.SHOPIFY_WEBHOOK_SECRET ?? "",
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID ?? "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    redirectUri: (process.env.GOOGLE_REDIRECT_URI || "").trim() || `${resolvedApiUrl}/api/v1/integrations/google/callback`,
    scopes: (process.env.GOOGLE_BUSINESS_SCOPES || "").trim() || "openid email https://www.googleapis.com/auth/business.manage",
  },
};

export function primaryFrontendUrl(): string {
  return config.frontendUrl.split(",")[0].trim().replace(/\/+$/, "");
}

export function validateRequiredConfig(): void {
  if (!config.databaseUrl) throw new Error("DATABASE_URL is not set");
}
//Test