import { AiProviderError, assertSafeProviderUrl } from "./openaiClient";

export interface GenerateImageOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size?: string;
  quality?: "low" | "medium" | "high" | "auto";
  timeoutMs?: number;
}

export interface GeneratedImage {
  buffer: Buffer;
  mimeType: string;
  model: string;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number;
}

function normalizeImagesUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/images/generations") ? path : `${path}/images/generations`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function imageErrorMessage(status: number, raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message.slice(0, 800);
  } catch {
    // fall through to raw text
  }
  return raw.slice(0, 800) || `Image provider returned HTTP ${status}`;
}

/** Calls an OpenAI-compatible /images/generations endpoint and returns the decoded image. */
export async function generateOpenAiImage(opts: GenerateImageOptions): Promise<GeneratedImage> {
  if (!opts.apiKey.trim()) {
    throw new AiProviderError("AI_API_KEY_MISSING", "AI API key is not configured", 400);
  }
  if (!opts.prompt.trim()) {
    throw new AiProviderError("IMAGE_PROMPT_EMPTY", "The AI did not describe an image", 502);
  }
  await assertSafeProviderUrl(opts.baseUrl);
  const url = normalizeImagesUrl(opts.baseUrl);
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 45_000, 5_000), 60_000);
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model,
        prompt: opts.prompt.trim(),
        n: 1,
        size: opts.size ?? "1024x1024",
        quality: opts.quality ?? "medium",
        output_format: "jpeg",
        output_compression: 85,
      }),
      signal: controller.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      throw new AiProviderError(
        res.status === 401 || res.status === 403 ? "AI_AUTH_FAILED" : "IMAGE_GENERATION_FAILED",
        imageErrorMessage(res.status, raw),
        res.status,
        res.status === 429 || res.status >= 500,
      );
    }

    let payload: {
      model?: string;
      data?: Array<{ b64_json?: string; url?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
    };
    try {
      payload = JSON.parse(raw) as typeof payload;
    } catch {
      throw new AiProviderError("AI_BAD_RESPONSE", "Image provider returned invalid JSON", 502);
    }

    const item = payload.data?.[0];
    let buffer: Buffer;
    let mimeType = "image/jpeg";
    if (item?.b64_json) {
      buffer = Buffer.from(item.b64_json, "base64");
    } else if (item?.url) {
      await assertSafeProviderUrl(item.url);
      const imageRes = await fetch(item.url, { signal: AbortSignal.timeout(30_000) });
      if (!imageRes.ok) {
        throw new AiProviderError(
          "IMAGE_GENERATION_FAILED",
          `Could not download the generated image (HTTP ${imageRes.status})`,
          502,
        );
      }
      mimeType = imageRes.headers.get("content-type") ?? mimeType;
      buffer = Buffer.from(await imageRes.arrayBuffer());
    } else {
      throw new AiProviderError("AI_EMPTY_RESPONSE", "Image provider returned no image", 502);
    }
    if (buffer.length === 0) {
      throw new AiProviderError("AI_EMPTY_RESPONSE", "Image provider returned an empty image", 502);
    }

    return {
      buffer,
      mimeType,
      model: payload.model ?? opts.model,
      promptTokens: payload.usage?.input_tokens ?? payload.usage?.prompt_tokens ?? null,
      completionTokens: payload.usage?.output_tokens ?? payload.usage?.completion_tokens ?? null,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new AiProviderError("AI_TIMEOUT", `Image generation timed out after ${timeoutMs}ms`, null, false);
    }
    throw new AiProviderError(
      "AI_NETWORK_ERROR",
      err instanceof Error ? err.message : "Image request failed",
      null,
      false,
    );
  } finally {
    clearTimeout(timer);
  }
}
