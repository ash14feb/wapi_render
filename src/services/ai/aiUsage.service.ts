import { prisma } from "../../config/prisma";
import type { ChatCompletionResult } from "./openaiClient";

export type AiUsageSource =
  | "AI_REPLY"
  | "CONVERSATION_SUMMARY"
  | "TEMPLATE_GENERATOR"
  | "AI_TEST"
  | "AI_PLAYGROUND"
  | "AI_SOCIAL_POST"
  | "AI_SOCIAL_IMAGE";

export interface AiUsageTotals {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiUsageQuery {
  limit?: number;
  cursor?: string;
  source?: string;
}

export interface AiUsageRow {
  id: string;
  source: string;
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  latencyMs: number | null;
  createdAt: Date;
}

export interface AiUsagePage {
  items: AiUsageRow[];
  nextCursor: string | null;
  totals: AiUsageTotals;
}

/** Fire-and-forget token accounting; AI replies must never fail because logging did. */
export function recordAiUsage(
  tenantId: string,
  source: AiUsageSource,
  result: Pick<ChatCompletionResult, "model" | "promptTokens" | "completionTokens" | "latencyMs">,
): void {
  const promptTokens = result.promptTokens ?? null;
  const completionTokens = result.completionTokens ?? null;
  const totalTokens =
    promptTokens === null && completionTokens === null ? null : (promptTokens ?? 0) + (completionTokens ?? 0);
  void prisma.aiUsageLog
    .create({
      data: {
        tenantId,
        source,
        model: result.model ?? null,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs: result.latencyMs ?? null,
      },
    })
    .catch(() => undefined);
}

/** Newest-first cursor page plus lifetime totals for the tenant. */
export async function listAiUsage(tenantId: string, query: AiUsageQuery): Promise<AiUsagePage> {
  const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
  const where = {
    tenantId,
    ...(query.source ? { source: query.source } : {}),
  };
  const [rows, aggregate] = await Promise.all([
    prisma.aiUsageLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        source: true,
        model: true,
        promptTokens: true,
        completionTokens: true,
        totalTokens: true,
        latencyMs: true,
        createdAt: true,
      },
    }),
    prisma.aiUsageLog.aggregate({
      where,
      _count: { _all: true },
      _sum: { promptTokens: true, completionTokens: true, totalTokens: true },
    }),
  ]);
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return {
    items,
    nextCursor: hasMore ? items[items.length - 1].id : null,
    totals: {
      requests: aggregate._count._all,
      promptTokens: aggregate._sum.promptTokens ?? 0,
      completionTokens: aggregate._sum.completionTokens ?? 0,
      totalTokens: aggregate._sum.totalTokens ?? 0,
    },
  };
}
