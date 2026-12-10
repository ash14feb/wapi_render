import crypto from "crypto";
import { prisma } from "../../config/prisma";

/** Every scope a public API key can hold. Keep in sync with public.routes.ts. */
export const API_KEY_SCOPES = [
  "messages:send",
  "whatsapp:read",
  "templates:read",
  "media:write",
  "conversations:read",
  "contacts:read",
  "contacts:write",
  "analytics:read",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
export type ApiKeyEnvironment = "live" | "test";

const KEY_PREFIX_BYTES = 9;
const KEY_SECRET_BYTES = 32;
const KEY_REGEX = /^(ul_(?:live|test)_[0-9a-f]{18})_([A-Za-z0-9_-]{43})$/;

const PUBLIC_SELECT = {
  id: true,
  name: true,
  keyPrefix: true,
  scopes: true,
  environment: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string;
  environment: string;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface PublicApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: ApiKeyScope[];
  environment: ApiKeyEnvironment;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface ApiKeyPrincipal {
  keyId: string;
  tenantId: string;
  keyName: string;
  keyPrefix: string;
  environment: ApiKeyEnvironment;
  scopes: ApiKeyScope[];
}

export class ApiKeyServiceError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function isApiKeyFormat(raw: string): boolean {
  return KEY_REGEX.test(raw);
}

export function isApiKeyScope(value: string): value is ApiKeyScope {
  return (API_KEY_SCOPES as readonly string[]).includes(value);
}

function hashKey(fullKey: string): string {
  return crypto.createHash("sha256").update(fullKey).digest("hex");
}

function generateKeyMaterial(environment: ApiKeyEnvironment): {
  key: string;
  keyPrefix: string;
  keyHash: string;
} {
  const publicId = crypto.randomBytes(KEY_PREFIX_BYTES).toString("hex");
  const secret = crypto.randomBytes(KEY_SECRET_BYTES).toString("base64url");
  const keyPrefix = `ul_${environment}_${publicId}`;
  const key = `${keyPrefix}_${secret}`;
  return { key, keyPrefix, keyHash: hashKey(key) };
}

function parseScopes(raw: string): ApiKeyScope[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is ApiKeyScope => typeof s === "string" && isApiKeyScope(s));
  } catch {
    return [];
  }
}

function toPublicApiKey(record: ApiKeyRecord): PublicApiKey {
  return {
    id: record.id,
    name: record.name,
    keyPrefix: record.keyPrefix,
    scopes: parseScopes(record.scopes),
    environment: record.environment === "test" ? "test" : "live",
    lastUsedAt: record.lastUsedAt,
    expiresAt: record.expiresAt,
    revokedAt: record.revokedAt,
    createdAt: record.createdAt,
  };
}

export interface CreateApiKeyInput {
  name: string;
  scopes: ApiKeyScope[];
  environment?: ApiKeyEnvironment;
  expiresAt?: Date | null;
}

export async function createApiKey(
  tenantId: string,
  createdByUserId: string | null,
  input: CreateApiKeyInput,
): Promise<{ apiKey: PublicApiKey; key: string }> {
  const environment = input.environment ?? "live";
  const { key, keyPrefix, keyHash } = generateKeyMaterial(environment);
  const record = await prisma.apiKey.create({
    data: {
      tenantId,
      name: input.name,
      keyPrefix,
      keyHash,
      scopes: JSON.stringify(input.scopes),
      environment,
      expiresAt: input.expiresAt ?? null,
      createdByUserId,
    },
    select: PUBLIC_SELECT,
  });
  return { apiKey: toPublicApiKey(record), key };
}

export async function listApiKeys(tenantId: string): Promise<PublicApiKey[]> {
  const records = await prisma.apiKey.findMany({
    where: { tenantId },
    orderBy: { createdAt: "desc" },
    select: PUBLIC_SELECT,
  });
  return records.map(toPublicApiKey);
}

export async function revokeApiKey(tenantId: string, id: string): Promise<PublicApiKey | null> {
  const existing = await prisma.apiKey.findFirst({ where: { id, tenantId }, select: PUBLIC_SELECT });
  if (!existing) return null;
  if (existing.revokedAt) return toPublicApiKey(existing);
  const record = await prisma.apiKey.update({
    where: { id: existing.id },
    data: { revokedAt: new Date() },
    select: PUBLIC_SELECT,
  });
  return toPublicApiKey(record);
}

export async function rotateApiKey(
  tenantId: string,
  id: string,
  createdByUserId: string | null,
): Promise<{ apiKey: PublicApiKey; key: string } | null> {
  const existing = await prisma.apiKey.findFirst({
    where: { id, tenantId },
    select: { ...PUBLIC_SELECT, revokedAt: true },
  });
  if (!existing || existing.revokedAt) return null;

  const environment: ApiKeyEnvironment = existing.environment === "test" ? "test" : "live";
  const { key, keyPrefix, keyHash } = generateKeyMaterial(environment);
  const [record] = await prisma.$transaction([
    prisma.apiKey.create({
      data: {
        tenantId,
        name: existing.name,
        keyPrefix,
        keyHash,
        scopes: existing.scopes,
        environment,
        expiresAt: existing.expiresAt,
        createdByUserId,
      },
      select: PUBLIC_SELECT,
    }),
    prisma.apiKey.update({
      where: { id: existing.id },
      data: { revokedAt: new Date() },
      select: PUBLIC_SELECT,
    }),
  ]);
  return { apiKey: toPublicApiKey(record), key };
}

/**
 * Resolves a raw key to its tenant. Only the SHA-256 hash is compared, and the
 * lookup goes through the stored prefix so a wrong key never scans the table.
 */
export async function verifyApiKey(raw: string): Promise<ApiKeyPrincipal | null> {
  const match = KEY_REGEX.exec(raw);
  if (!match) return null;
  const keyPrefix = match[1];
  const record = await prisma.apiKey.findUnique({
    where: { keyPrefix },
    select: { id: true, tenantId: true, name: true, keyPrefix: true, keyHash: true, scopes: true, environment: true, expiresAt: true, revokedAt: true, lastUsedAt: true },
  });
  if (!record || record.revokedAt) return null;
  if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) return null;

  const presented = Buffer.from(hashKey(raw), "hex");
  const stored = Buffer.from(record.keyHash, "hex");
  if (presented.length !== stored.length || !crypto.timingSafeEqual(presented, stored)) return null;

  // lastUsedAt is informational; throttle writes to once a minute per key.
  if (!record.lastUsedAt || Date.now() - record.lastUsedAt.getTime() > 60_000) {
    void prisma.apiKey
      .update({ where: { id: record.id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
  }

  return {
    keyId: record.id,
    tenantId: record.tenantId,
    keyName: record.name,
    keyPrefix: record.keyPrefix,
    environment: record.environment === "test" ? "test" : "live",
    scopes: parseScopes(record.scopes),
  };
}