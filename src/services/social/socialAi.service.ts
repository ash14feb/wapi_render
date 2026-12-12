import { randomUUID } from "node:crypto";
import { config } from "../../config/env";
import { AiServiceError, getAiGenerationConfig } from "../ai/aiSettings.service";
import { loadActiveKnowledge, loadActiveOffers, loadBusinessName } from "../ai/aiContext.service";
import { AiProviderError, chatCompletion, isOfficialOpenAi } from "../ai/openaiClient";
import { buildSocialPostSystemPrompt } from "../ai/promptBuilder";
import { recordAiUsage } from "../ai/aiUsage.service";

const CAPTION_LIMIT = 2200;
const IMAGE_PROMPT_LIMIT = 280;
const WARM_BUDGET_MS = 25_000;
const WARM_INTERVAL_MS = 2_500;

export interface SocialAiDraft {
  caption: string;
  hashtags: string[];
  imageUrl: string;
  imagePrompt: string;
  imageReady: boolean;
  model: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** ImageKit's genimg prompt lives in the URL path, so strip characters that break it. */
export function sanitizeImagePrompt(prompt: string): string {
  return prompt
    .replace(/["'`<>\\]/g, " ")
    .replace(/[/:?#%,&|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, IMAGE_PROMPT_LIMIT)
    .trim();
}

export function buildGeneratedImageUrl(tenantId: string, imagePrompt: string): string {
  const endpoint = config.imagekit.urlEndpoint;
  if (!endpoint) {
    throw new AiServiceError("IMAGEKIT_NOT_CONFIGURED", "Image hosting is not configured", 503);
  }
  const prompt = sanitizeImagePrompt(imagePrompt);
  if (!prompt) {
    throw new AiServiceError("IMAGE_PROMPT_EMPTY", "The AI did not describe an image — try again", 502);
  }
  const folder = config.imagekit.folder.replace(/\/+$/, "");
  const path = `${folder}/${tenantId}/ai-${randomUUID()}.jpg`;
  return `${endpoint}/ik-genimg-prompt-${encodeURIComponent(prompt)}${path}`;
}

export function normalizeHashtags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const tag = item
      .trim()
      .replace(/^#+/, "")
      .replace(/[^\p{L}\p{N}_]/gu, "");
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(`#${tag.slice(0, 40)}`);
    if (tags.length >= 10) break;
  }
  return tags;
}

export function composeCaption(caption: string, hashtags: string[]): string {
  const base = caption.trim().slice(0, CAPTION_LIMIT);
  if (hashtags.length === 0) return base;
  const tags = hashtags.join(" ");
  if (!base) return tags.slice(0, CAPTION_LIMIT);
  const room = CAPTION_LIMIT - tags.length - 2;
  const trimmed = base.length > room ? base.slice(0, Math.max(room, 0)).trimEnd() : base;
  return `${trimmed}\n\n${tags}`.slice(0, CAPTION_LIMIT);
}

function parseDraft(content: string): Record<string, unknown> | null {
  let text = content.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) text = fenced[1];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * ImageKit renders a genimg URL lazily on first request and may reply with an
 * intermediate HTML page. Warm it here so Meta fetches the finished JPEG later.
 */
async function warmGeneratedImage(url: string): Promise<boolean> {
  const deadline = Date.now() + WARM_BUDGET_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      const intermediate = res.headers.get("is-intermediate-response") === "true";
      const contentType = res.headers.get("content-type") ?? "";
      await res.arrayBuffer().catch(() => undefined);
      if (!intermediate && contentType.startsWith("image/")) return true;
      if (!intermediate && res.status >= 400 && res.status < 500) {
        throw new AiServiceError(
          "IMAGE_GENERATION_FAILED",
          `ImageKit rejected the AI image request (HTTP ${res.status}). Check ImageKit AI access for this account.`,
          502,
        );
      }
    } catch (err) {
      if (err instanceof AiServiceError) throw err;
    }
    await sleep(WARM_INTERVAL_MS);
  }
  return false;
}

export async function generateSocialPostDraft(
  tenantId: string,
  prompt: string,
): Promise<SocialAiDraft> {
  const aiConfig = await getAiGenerationConfig(tenantId);
  if (!aiConfig) {
    throw new AiServiceError(
      "AI_NOT_CONFIGURED",
      "Add an AI API key and model in AI Agent settings before generating posts",
      409,
    );
  }

  const [businessName, knowledge, offers] = await Promise.all([
    loadBusinessName(tenantId),
    loadActiveKnowledge(tenantId),
    loadActiveOffers(tenantId),
  ]);

  const systemPrompt = buildSocialPostSystemPrompt({
    config: aiConfig,
    businessName,
    knowledge,
    offers,
  });

  let result;
  try {
    result = await chatCompletion({
      baseUrl: aiConfig.providerBaseUrl,
      apiKey: aiConfig.apiKey,
      model: aiConfig.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: prompt },
      ],
      temperature: Math.min(aiConfig.temperature, 0.9),
      maxTokens: Math.min(Math.max(aiConfig.maxTokens, 500), 1000),
      timeoutMs: aiConfig.requestTimeoutMs,
      maxRetries: aiConfig.maxRetries,
      jsonMode: isOfficialOpenAi(aiConfig.providerBaseUrl),
    });
  } catch (err) {
    if (err instanceof AiProviderError) {
      throw new AiServiceError(err.code, err.message, err.status ?? 502);
    }
    throw err;
  }
  recordAiUsage(tenantId, "AI_SOCIAL_POST", result);

  const parsed = parseDraft(result.content);
  const caption = typeof parsed?.caption === "string" ? parsed.caption.trim() : "";
  if (!caption) {
    throw new AiServiceError(
      "AI_BAD_RESPONSE",
      "The AI did not return a usable caption — adjust the prompt and try again",
      502,
    );
  }
  const hashtags = normalizeHashtags(parsed?.hashtags);
  const imagePrompt =
    typeof parsed?.image_prompt === "string" && parsed.image_prompt.trim()
      ? parsed.image_prompt.trim()
      : `${businessName} social media post`;
  const imageUrl = buildGeneratedImageUrl(tenantId, imagePrompt);
  const imageReady = await warmGeneratedImage(imageUrl);

  return {
    caption: composeCaption(caption, hashtags),
    hashtags,
    imageUrl,
    imagePrompt,
    imageReady,
    model: result.model,
  };
}
