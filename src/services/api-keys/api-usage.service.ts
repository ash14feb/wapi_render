import { prisma } from "../../config/prisma";

export interface ApiUsageQuery {
  limit?: number;
  cursor?: string;
  keyId?: string;
  status?: number;
}

export interface ApiUsageLogRow {
  id: string;
  keyName: string;
  keyPrefix: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  ip: string | null;
  userAgent: string | null;
  recipientMasked: string | null;
  createdAt: Date;
}

export interface ApiUsagePage {
  items: ApiUsageLogRow[];
  nextCursor: string | null;
}

/** Newest-first cursor page of metadata-only API usage rows for a tenant. */
export async function listApiUsage(tenantId: string, query: ApiUsageQuery): Promise<ApiUsagePage> {
  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const rows = await prisma.apiUsageLog.findMany({
    where: {
      tenantId,
      ...(query.keyId ? { apiKeyId: query.keyId } : {}),
      ...(query.status ? { statusCode: query.status } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      keyName: true,
      keyPrefix: true,
      method: true,
      path: true,
      statusCode: true,
      durationMs: true,
      ip: true,
      userAgent: true,
      recipientMasked: true,
      createdAt: true,
    },
  });
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}
