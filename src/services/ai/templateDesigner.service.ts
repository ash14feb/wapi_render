import { AiServiceError, getRuntimeAiConfig } from "./aiSettings.service";
import { loadActiveKnowledge, loadActiveOffers, loadBusinessName } from "./aiContext.service";
import { AiProviderError, chatCompletion } from "./openaiClient";
import type { AiTemplateDraft, AiTemplateGenerateInput } from "../../validators/ai.validator";
import {
  createTemplateSchema,
  type CreateTemplateInput,
} from "../whatsapp/templates.service";
import { validateTemplateContent, sanitizeHeaderText } from "../../utils/templates";
import { recordAiUsage } from "./aiUsage.service";

export interface TemplateDraftIssue {
  field: string;
  message: string;
}

export interface TemplateDraftResult {
  draft: AiTemplateDraft;
  issues: TemplateDraftIssue[];
}

function stripCodeFences(value: string): string {
  const trimmed = value.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function extractJsonObject(value: string): string | null {
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  return value.slice(start, end + 1);
}

/** Slice to max chars without leaving a half-written {{variable}} at the cut point. */
function clampText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max);
  const open = cut.lastIndexOf("{{");
  if (open !== -1 && cut.indexOf("}}", open) === -1) cut = cut.slice(0, open);
  return cut.trimEnd();
}

/** Meta only accepts plain text in text headers: no line breaks, formatting, emoji or braces. */
function toTemplateName(raw: unknown): string {
  const text = typeof raw === "string" ? raw : "";
  let name = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
  if (!name) name = `offer_${Date.now().toString(36)}`;
  if (!/^[a-z]/.test(name)) name = `t_${name}`;
  return name;
}

function normalizeButtons(raw: unknown): AiTemplateDraft["buttons"] {
  if (!Array.isArray(raw)) return [];
  const out: AiTemplateDraft["buttons"] = [];
  for (const item of raw) {
    if (out.length >= 3) break;
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    const text = typeof b.text === "string" ? b.text.trim().slice(0, 25) : "";
    if (!text) continue;
    const type = String(b.type ?? "").toUpperCase();
    if (type === "URL") {
      const url = typeof b.url === "string" ? b.url.trim() : "";
      if (!/^https?:\/\/.+/.test(url)) continue;
      const example = typeof b.example === "string" && b.example.trim() ? b.example.trim().slice(0, 2000) : undefined;
      out.push({ type: "URL", text, url, ...(example ? { example } : {}) });
    } else {
      out.push({ type: "QUICK_REPLY", text });
    }
  }
  return out;
}

function buildOffersText(
  offers: Array<{
    name: string;
    code: string | null;
    description: string | null;
    discountType: string;
    discountValue: number;
  }>,
): string {
  if (offers.length === 0) return "- No offers are configured. Do not invent a discount or price.";
  return offers
    .map((offer) => {
      const value =
        offer.discountType === "PERCENT"
          ? `${offer.discountValue}% off`
          : `${offer.discountValue} off`;
      return `- ${offer.name}: ${value}${offer.code ? `, code ${offer.code}` : ""}${offer.description ? ` — ${offer.description}` : ""}`;
    })
    .join("\n");
}

/**
 * Asks the configured AI provider for a WhatsApp MARKETING template draft.
 * The result is validated but never submitted — a human edits and approves it.
 */
export async function generateTemplateDraft(
  tenantId: string,
  input: AiTemplateGenerateInput,
): Promise<TemplateDraftResult> {
  const runtime = await getRuntimeAiConfig(tenantId);
  if (!runtime) {
    throw new AiServiceError(
      "AI_NOT_CONFIGURED",
      "Enable the AI agent and add a provider API key in AI Agent settings before generating templates.",
      400,
    );
  }

  const [businessName, knowledge, offers] = await Promise.all([
    loadBusinessName(tenantId),
    loadActiveKnowledge(tenantId),
    loadActiveOffers(tenantId),
  ]);

  const knowledgeText =
    knowledge.length === 0
      ? "- No extra business knowledge configured."
      : knowledge
          .slice(0, 12)
          .map((entry) => `- ${entry.title}: ${entry.content.slice(0, 600)}`)
          .join("\n");

  const systemPrompt = `You are an expert WhatsApp Business marketing copywriter for the business "${businessName}".
Write ONE WhatsApp MARKETING message template for the requested seasonal event/campaign.

META TEMPLATE RULES (must follow exactly):
- "name": lowercase letters, digits and underscores only, max 60 chars, descriptive and unique for this campaign.
- "bodyText": 1-1024 characters. Use {{1}}, {{2}}, ... placeholders only when a customer name/order detail makes the message better. Variables must be sequential from {{1}} and written exactly as {{1}} (no named variables like {{first_name}}, no spaces inside the braces). Never start or end the body with a variable, never put a variable alone on a line, never place two variables next to each other (put a word between them), and keep a space between variables and adjacent words.
- "examples": exactly one short sample value per body variable, in order. Empty array when the body has no variables.
- "headerText": optional, max 60 characters. Plain text only — no variables, braces, line breaks, emojis or formatting characters (* _ ~ \`).
- "footerText": optional, max 60 characters, no variables.
- "buttons": at most 3 total. Allowed types: "QUICK_REPLY" (text only) or "URL" (text + https url, optional example). Do not invent URLs; only include a URL button if the business website is known, otherwise use QUICK_REPLY.
- Only mention discounts, prices or offers that appear in APPROVED OFFERS. Never invent facts, prices, guarantees or deadlines.
- Sound like a real marketing message in the requested language and tone, with at most 3 emoji.
- Stay under WhatsApp's practical length: 3-5 short sentences.

Respond with ONLY this JSON object (no markdown):
{"name":"...","headerText":"...","bodyText":"...","footerText":"...","examples":["..."],"buttons":[{"type":"QUICK_REPLY","text":"..."}]}`;

  const userPrompt = `EVENT: ${input.eventLabel}${input.eventDate ? ` (${input.eventDate})` : ""}
MARKETING DESCRIPTION FROM THE OWNER: ${input.description}
LANGUAGE CODE: ${input.language}
TONE: ${input.tone}

APPROVED OFFERS:
${buildOffersText(offers)}

BUSINESS KNOWLEDGE:
${knowledgeText}`;

  let content: string;
  try {
    const result = await chatCompletion({
      baseUrl: runtime.providerBaseUrl,
      apiKey: runtime.apiKey,
      model: runtime.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: Math.min(runtime.temperature, 1),
      maxTokens: 1200,
      timeoutMs: runtime.requestTimeoutMs,
      maxRetries: runtime.maxRetries,
      jsonMode: true,
    });
    content = result.content;
    recordAiUsage(tenantId, "TEMPLATE_GENERATOR", result);
  } catch (err) {
    if (err instanceof AiProviderError) {
      throw new AiServiceError(err.code, err.message, err.status ?? 502);
    }
    throw new AiServiceError("AI_REQUEST_FAILED", err instanceof Error ? err.message : "AI request failed", 502);
  }

  const cleaned = stripCodeFences(content);
  const candidateJson = cleaned.startsWith("{") ? cleaned : extractJsonObject(cleaned);
  if (!candidateJson) {
    throw new AiServiceError("AI_TEMPLATE_INVALID", "The AI response did not contain a template", 502);
  }
  let parsedRaw: Record<string, unknown>;
  try {
    parsedRaw = JSON.parse(candidateJson) as Record<string, unknown>;
  } catch {
    throw new AiServiceError("AI_TEMPLATE_INVALID", "The AI response was not valid JSON; try generating again", 502);
  }

  const bodyText = typeof parsedRaw.bodyText === "string" ? parsedRaw.bodyText.trim() : "";
  if (!bodyText) {
    throw new AiServiceError("AI_TEMPLATE_INVALID", "The AI response had no message body; try generating again", 502);
  }
  const headerText = typeof parsedRaw.headerText === "string" ? clampText(sanitizeHeaderText(parsedRaw.headerText), 60) : "";
  const footerText = typeof parsedRaw.footerText === "string" ? clampText(parsedRaw.footerText.trim(), 60) : "";
  const examples = Array.isArray(parsedRaw.examples)
    ? parsedRaw.examples
        .filter((value): value is string => typeof value === "string" && value.trim() !== "")
        .map((value) => clampText(value.trim(), 1024))
        .slice(0, 20)
    : [];

  const draft: AiTemplateDraft = {
    name: toTemplateName(parsedRaw.name),
    language: input.language,
    category: "MARKETING",
    headerText,
    bodyText: clampText(bodyText, 1024),
    footerText,
    examples,
    buttons: normalizeButtons(parsedRaw.buttons),
  };

  const templateInput: CreateTemplateInput = {
    name: draft.name,
    language: draft.language,
    category: "MARKETING",
    headerFormat: draft.headerText ? "TEXT" : "NONE",
    ...(draft.headerText ? { headerText: draft.headerText } : {}),
    bodyText: draft.bodyText,
    ...(draft.footerText ? { footerText: draft.footerText } : {}),
    examples: draft.examples,
    ...(draft.buttons.length > 0 ? { buttons: draft.buttons } : {}),
  };

  const issues: TemplateDraftIssue[] = [];
  const schemaParsed = createTemplateSchema.safeParse(templateInput);
  if (!schemaParsed.success) {
    issues.push(
      ...schemaParsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "template",
        message: issue.message,
      })),
    );
  }
  issues.push(
    ...validateTemplateContent({
      name: draft.name,
      bodyText: draft.bodyText,
      headerText: draft.headerText || undefined,
      footerText: draft.footerText || undefined,
      examples: draft.examples,
    }).map((issue) => ({ field: issue.field, message: issue.message })),
  );

  return { draft, issues };
}
