import { randomUUID } from "node:crypto";
import { AiServiceError, getAiGenerationConfig } from "../ai/aiSettings.service";
import { loadActiveKnowledge, loadActiveOffers, loadBusinessName } from "../ai/aiContext.service";
import { AiProviderError, chatCompletion, isOfficialOpenAi } from "../ai/openaiClient";
import { generateOpenAiImage, generateOpenAiImageEdit } from "../ai/openaiImages.service";
import { buildSocialPostSystemPrompt } from "../ai/promptBuilder";
import { recordAiUsage } from "../ai/aiUsage.service";
import {
  downloadImageKitAsset,
  getBrandLogo,
  uploadSocialImage,
  type DownloadedImageKitAsset,
} from "./imagekit.service";
import { SocialServiceError } from "./social.errors";

const CAPTION_LIMIT = 2200;
const IMAGE_MODEL = "gpt-image-2.6-sunburst";
const IMAGE_SIZE = "1024x1024";
const IMAGE_QUALITY = "medium";
/** Keep caption + image + upload inside the 60s serverless limit. */
const CHAT_TIMEOUT_MS = 15_000;
const IMAGE_TIMEOUT_BUDGET_MS = 35_000;
const LOGO_INSTRUCTION =
  "The attached image is the brand logo. Reproduce it faithfully and unmodified, prominently in the composition. Do not replace or redraw it.";

export interface SocialAiDraft {
  caption: string;
  hashtags: string[];
  imageUrl: string | null;
  imagePrompt: string | null;
  imageReady: boolean;
  logoUsed: boolean;
  model: string;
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

function imageFailure(err: AiProviderError): AiServiceError {
  const hint =
    err.status === 404 || /model|does not exist|not found|permission/i.test(err.message)
      ? " Add an OpenAI API key with access to gpt-image-2.6-sunburst in AI Agent settings."
      : "";
  return new AiServiceError(
    err.code === "AI_AUTH_FAILED" ? "AI_AUTH_FAILED" : "IMAGE_GENERATION_FAILED",
    `${err.message}${hint}`,
    err.status ?? 502,
  );
}

export async function generateSocialPostDraft(
  tenantId: string,
  prompt: string,
  generateImage = false,
  includeLogo = false,
): Promise<SocialAiDraft> {
  const wantsLogo = generateImage && includeLogo;
  const aiConfig = await getAiGenerationConfig(tenantId);
  if (!aiConfig) {
    throw new AiServiceError(
      "AI_NOT_CONFIGURED",
      "Add an AI API key and model in AI Agent settings before generating posts",
      409,
    );
  }

  // Resolve the logo up front so a missing logo fails before spending a chat call, and so the
  // download overlaps with caption generation.
  let logoDownload: Promise<DownloadedImageKitAsset> | null = null;
  let logoFileName = "logo.png";
  if (wantsLogo) {
    try {
      const logo = await getBrandLogo(tenantId);
      if (!logo) {
        throw new AiServiceError(
          "LOGO_NOT_FOUND",
          "Upload a brand logo in the AI panel before including it in generated images",
          409,
        );
      }
      logoFileName = logo.name || logoFileName;
      logoDownload = downloadImageKitAsset(logo.url);
      // Mark as handled in case the caption call fails before we await it.
      void logoDownload.catch(() => undefined);
    } catch (err) {
      if (err instanceof SocialServiceError) {
        throw new AiServiceError(err.code, err.message, err.status);
      }
      throw err;
    }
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
    includeImage: generateImage,
    includeLogo: wantsLogo,
  });

  const startedAt = Date.now();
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
      timeoutMs: Math.min(aiConfig.requestTimeoutMs, CHAT_TIMEOUT_MS),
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

  let imageUrl: string | null = null;
  let imagePrompt: string | null = null;
  let logoUsed = false;
  if (generateImage) {
    imagePrompt =
      typeof parsed?.image_prompt === "string" && parsed.image_prompt.trim()
        ? parsed.image_prompt.trim()
        : `A photorealistic, on-brand square social media visual for ${businessName}. ${
            wantsLogo
              ? "Feature the brand logo prominently."
              : "No text, words, logos, or watermarks."
          }`;

    let image;
    try {
      const timeoutMs = Math.max(8_000, IMAGE_TIMEOUT_BUDGET_MS - (Date.now() - startedAt));
      if (logoDownload) {
        const logoAsset = await logoDownload;
        image = await generateOpenAiImageEdit({
          baseUrl: aiConfig.providerBaseUrl,
          apiKey: aiConfig.apiKey,
          model: IMAGE_MODEL,
          prompt: `${imagePrompt}\n\n${LOGO_INSTRUCTION}`,
          image: { buffer: logoAsset.buffer, mimeType: logoAsset.mimeType, fileName: logoFileName },
          size: IMAGE_SIZE,
          quality: IMAGE_QUALITY,
          timeoutMs,
        });
        logoUsed = true;
      } else {
        image = await generateOpenAiImage({
          baseUrl: aiConfig.providerBaseUrl,
          apiKey: aiConfig.apiKey,
          model: IMAGE_MODEL,
          prompt: imagePrompt,
          size: IMAGE_SIZE,
          quality: IMAGE_QUALITY,
          timeoutMs,
        });
      }
    } catch (err) {
      if (err instanceof AiProviderError) throw imageFailure(err);
      if (err instanceof SocialServiceError) {
        throw new AiServiceError(err.code, err.message, err.status);
      }
      throw err;
    }
    recordAiUsage(tenantId, "AI_SOCIAL_IMAGE", image);

    try {
      const upload = await uploadSocialImage({
        tenantId,
        data: image.buffer,
        mimeType: image.mimeType,
        fileName: `ai-${randomUUID()}.jpg`,
      });
      imageUrl = upload.url;
    } catch (err) {
      if (err instanceof SocialServiceError) {
        throw new AiServiceError(err.code, err.message, err.status);
      }
      throw err;
    }
  }

  return {
    caption: composeCaption(caption, hashtags),
    hashtags,
    imageUrl,
    imagePrompt,
    imageReady: Boolean(imageUrl),
    logoUsed,
    model: result.model,
  };
}
