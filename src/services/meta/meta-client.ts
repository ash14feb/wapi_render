// Minimal Meta Graph API client for WhatsApp Cloud API template sends.
// Endpoint shape follows the official WhatsApp Cloud API:
//   POST https://graph.facebook.com/{graphVersion}/{phoneNumberId}/messages
//   body: { messaging_product: "whatsapp", to, type: "template",
//           template: { name, language: { code }, components? } }
// No Meta secrets are logged here.

export class MetaApiError extends Error {
  status: number;
  metaCode?: number;
  metaBody?: unknown;

  constructor(message: string, status: number, metaBody?: unknown, metaCode?: number) {
    super(message);
    this.name = "MetaApiError";
    this.status = status;
    this.metaBody = metaBody;
    this.metaCode = metaCode;
  }
}

export interface TemplateComponent {
  type: "header" | "body" | "button";
  sub_type?: "quick_reply" | "url" | "copy_code";
  index?: string;
  parameters?: Array<
    | { type: "text"; text: string }
    | { type: "coupon_code"; coupon_code: string }
    | { type: "image" | "video" | "document"; image?: { link?: string; id?: string }; video?: { link?: string; id?: string }; document?: { link?: string; id?: string } }
  >;
}

export interface SendTemplateParams {
  phoneNumberId: string;
  accessToken: string;
  graphVersion: string;
  to: string;
  templateName: string;
  language: string;
  components?: TemplateComponent[];
}

export type FetchFn = typeof fetch;

function sanitizeVersion(v: string): string {
  const cleaned = v.trim().replace(/^v/, "");
  if (!/^\d+\.\d+$/.test(cleaned)) throw new Error("Invalid META_GRAPH_VERSION");
  return `v${cleaned}`;
}

export interface SendTextParams {
  phoneNumberId: string;
  accessToken: string;
  graphVersion: string;
  to: string;
  body: string;
}

async function postMessagesApi(
  url: string,
  accessToken: string,
  body: unknown,
  fetchFn: FetchFn,
): Promise<string> {

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new MetaApiError(
      `Meta request failed: ${err instanceof Error ? err.message : "network error"}`,
      502,
    );
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const errObj =
      data && typeof data === "object" && "error" in data
        ? (data as { error?: { message?: string; code?: number } }).error
        : undefined;
    // Never include the access token in the error.
    throw new MetaApiError(
      errObj?.message ?? `Meta API error (HTTP ${res.status})`,
      res.status,
      data,
      errObj?.code,
    );
  }

  const id =
    data && typeof data === "object" && "messages" in data
      ? (data as { messages?: Array<{ id?: string }> }).messages?.[0]?.id
      : undefined;
  if (!id) throw new MetaApiError("Meta API returned no message id", 502, data);
  return id;
}

export async function sendTemplateMessage(
  params: SendTemplateParams,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.phoneNumberId)}/messages`;

  return postMessagesApi(
    url,
    params.accessToken,
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "template",
      template: {
        name: params.templateName,
        language: { code: params.language },
        ...(params.components ? { components: params.components } : {}),
      },
    },
    fetchFn,
  );
}

export interface FetchTemplatesParams {
  wabaId: string;
  accessToken: string;
  graphVersion: string;
}

export interface CreateTemplateParams {
  wabaId: string;
  accessToken: string;
  graphVersion: string;
  name: string;
  language: string;
  category: "UTILITY" | "MARKETING" | "AUTHENTICATION";
  components: Array<Record<string, unknown>>;
}

export async function createMessageTemplate(
  params: CreateTemplateParams,
  fetchFn: FetchFn = fetch,
): Promise<{ id: string; status: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.wabaId)}/message_templates`;

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: JSON.stringify({
        name: params.name,
        language: params.language,
        // Creation enums are UPPERCASE (matches API reference + list responses).
        // Lowercase values are rejected with (#100) Invalid parameter.
        category: params.category.toUpperCase(),
        components: params.components.map((c) => ({
          ...c,
          type: typeof c.type === "string" ? (c.type as string).toUpperCase() : c.type,
          format: typeof c.format === "string" ? (c.format as string).toUpperCase() : c.format,
        })),
      }),
    });
  } catch (err) {
    throw new MetaApiError(
      `Meta request failed: ${err instanceof Error ? err.message : "network error"}`,
      502,
    );
  }

  let data: { id?: string; status?: string; error?: { message?: string; code?: number } };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    throw new MetaApiError("Meta API returned invalid JSON", 502);
  }
  if (!res.ok) {
    throw new MetaApiError(
      data.error?.message ?? `Meta API error (HTTP ${res.status})`,
      res.status,
      data,
      data.error?.code,
    );
  }
  if (!data.id) throw new MetaApiError("Meta API returned no template id", 502, data);
  return { id: data.id, status: (data.status ?? "PENDING").toUpperCase() };
}

export interface UploadMediaParams {
  appId: string;
  accessToken: string;
  graphVersion: string;
  fileName: string;
  mimeType: string;
  data: Uint8Array;
}
/**
 * Meta Resumable Upload (single-shot, small files) — for TEMPLATE CREATION
 * samples only:
 *   1. POST /{v}/{appId}/uploads {file_name, file_length, file_type} -> {id: session}
 *   2. POST /{v}/{session} with raw bytes + file_offset:0 -> {h: handle}
 * The "h" handle is valid ONLY as example.header_handle at creation time.
 * It is NOT a valid send-time media id (use uploadSendMedia for sends).
 */
export async function uploadMediaToMeta(
  params: UploadMediaParams,
  fetchFn: FetchFn = fetch,
): Promise<{ handle: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const auth = { Authorization: `Bearer ${params.accessToken}` };

  let sessionRes: Response;
  try {
    sessionRes = await fetchFn(
      `https://graph.facebook.com/${version}/${encodeURIComponent(params.appId)}/uploads`,
      {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({
          file_name: params.fileName,
          file_length: params.data.byteLength,
          file_type: params.mimeType,
        }),
      },
    );
  } catch (err) {
    throw new MetaApiError(
      `Meta upload session failed: ${err instanceof Error ? err.message : "network error"}`,
      502,
    );
  }
  let session: { id?: string; error?: { message?: string; code?: number } };
  try {
    session = (await sessionRes.json()) as typeof session;
  } catch {
    throw new MetaApiError("Meta API returned invalid JSON", 502);
  }
  if (!sessionRes.ok || !session.id) {
    throw new MetaApiError(
      session.error?.message ?? `Meta upload session failed (HTTP ${sessionRes.status})`,
      sessionRes.status,
      session,
      session.error?.code,
    );
  }

  let uploadRes: Response;
  try {
    // NOTE: session.id is a complete path token (e.g. "upload:MTph...?sig=...").
    // It must NOT be URL-encoded — encoding breaks Meta's object lookup.
    uploadRes = await fetchFn(
      `https://graph.facebook.com/${version}/${session.id}`,
      {
        method: "POST",
        headers: { ...auth, "Content-Type": params.mimeType, file_offset: "0" },
        body: Buffer.from(params.data),
      },
    );
  } catch (err) {
    throw new MetaApiError(
      `Meta upload failed: ${err instanceof Error ? err.message : "network error"}`,
      502,
    );
  }
  let uploaded: { h?: string; error?: { message?: string; code?: number } };
  try {
    uploaded = (await uploadRes.json()) as typeof uploaded;
  } catch {
    throw new MetaApiError("Meta API returned invalid JSON", 502);
  }
  if (!uploadRes.ok || !uploaded.h) {
    throw new MetaApiError(
      uploaded.error?.message ?? `Meta upload failed (HTTP ${uploadRes.status})`,
      uploadRes.status,
      uploaded,
      uploaded.error?.code,
    );
  }
  return { handle: uploaded.h };
}

export interface SendMediaParams {
  phoneNumberId: string;
  accessToken: string;
  graphVersion: string;
  fileName: string;
  mimeType: string;
  data: Uint8Array;
}

/**
 * Phone-number media upload — for SEND-TIME header media:
 *   POST /{v}/{phoneNumberId}/media (multipart: file + messaging_product)
 *   -> {id: numeric media id}
 * Use this id as image/video/document id in template send payloads.
 */
export async function uploadSendMedia(
  params: SendMediaParams,
  fetchFn: FetchFn = fetch,
): Promise<{ id: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  // Copy into a plain ArrayBuffer (always a valid BlobPart on every TS/lib.dom
  // version) instead of passing the Uint8Array view directly, whose generic
  // ArrayBufferLike backing trips TS2322 on stricter builds.
  const _bytes = params.data;
  const _copy: ArrayBuffer = new ArrayBuffer(_bytes.byteLength);
  new Uint8Array(_copy).set(_bytes);
  form.append(
    "file",
    new Blob([_copy], { type: params.mimeType }),
    params.fileName,
  );

  let res: Response;
  try {
    res = await fetchFn(
      `https://graph.facebook.com/${version}/${encodeURIComponent(params.phoneNumberId)}/media`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${params.accessToken}` },
        body: form,
      },
    );
  } catch (err) {
    throw new MetaApiError(
      `Meta media upload failed: ${err instanceof Error ? err.message : "network error"}`,
      502,
    );
  }
  let data: { id?: string; error?: { message?: string; code?: number } };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    throw new MetaApiError("Meta API returned invalid JSON", 502);
  }
  if (!res.ok || !data.id) {
    throw new MetaApiError(
      data.error?.message ?? `Meta media upload failed (HTTP ${res.status})`,
      res.status,
      data,
      data.error?.code,
    );
  }
  return { id: data.id };
}

export async function fetchMessageTemplates(
  params: FetchTemplatesParams,
  fetchFn: FetchFn = fetch,
): Promise<unknown[]> {
  const version = sanitizeVersion(params.graphVersion);
  let url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.wabaId)}` +
    `/message_templates?fields=name,language,status,category,components&limit=100`;

  const all: unknown[] = [];
  for (let page = 0; page < 5 && url; page += 1) {
    let res: Response;
    try {
      res = await fetchFn(url, {
        headers: { Authorization: `Bearer ${params.accessToken}` },
      });
    } catch (err) {
      throw new MetaApiError(
        `Meta request failed: ${err instanceof Error ? err.message : "network error"}`,
        502,
      );
    }
    let data: { data?: unknown[]; paging?: { next?: string }; error?: { message?: string; code?: number } };
    try {
      data = (await res.json()) as typeof data;
    } catch {
      throw new MetaApiError("Meta API returned invalid JSON", 502);
    }
    if (!res.ok) {
      throw new MetaApiError(
        data.error?.message ?? `Meta API error (HTTP ${res.status})`,
        res.status,
        data,
        data.error?.code,
      );
    }
    if (Array.isArray(data.data)) all.push(...data.data);
    url = data.paging?.next ?? "";
  }
  return all;
}

export async function sendTextMessage(
  params: SendTextParams,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.phoneNumberId)}/messages`;

  return postMessagesApi(
    url,
    params.accessToken,
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "text",
      text: { body: params.body, preview_url: false },
    },
    fetchFn,
  );
}

export interface MarkReadTypingParams {
  phoneNumberId: string;
  accessToken: string;
  graphVersion: string;
  messageId: string;
}

/**
 * Marks an inbound message as read and shows the native WhatsApp typing
 * indicator. The indicator dismisses when the reply is sent or after ~25s,
 * so callers re-ping for slow replies. Best-effort: resolves false instead of
 * throwing (older graph versions may not support typing_indicator).
 */
export async function markReadWithTyping(
  params: MarkReadTypingParams,
  fetchFn: FetchFn = fetch,
): Promise<boolean> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.phoneNumberId)}/messages`;
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.accessToken}` },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: params.messageId,
        typing_indicator: { type: "text" },
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface SendChatMediaParams {
  phoneNumberId: string;
  accessToken: string;
  graphVersion: string;
  to: string;
  kind: "image" | "video" | "document";
  link?: string;
  id?: string;
  caption?: string;
  filename?: string;
}

export interface ExchangeCodeParams {
  appId: string;
  appSecret: string;
  code: string;
  redirectUri?: string;
  /** Graph version for the token exchange. Defaults to the WhatsApp Embedded Signup version. */
  graphVersion?: string;
}

/** Exchange an Embedded Signup or Unified Login `code` for an access token (server-side only). */
export async function exchangeSignupCode(
  params: ExchangeCodeParams,
  fetchFn: FetchFn = fetch,
): Promise<{ accessToken: string; tokenType: string; expiresIn?: number }> {
  if (!params.appId || !params.appSecret || !params.code) {
    throw new MetaApiError("Missing Meta app credentials or signup code", 400);
  }
  const qs = new URLSearchParams({
    client_id: params.appId,
    client_secret: params.appSecret,
    code: params.code,
    ...(params.redirectUri ? { redirect_uri: params.redirectUri } : {}),
  });
  const url = `https://graph.facebook.com/${sanitizeVersion(params.graphVersion ?? "v21.0")}/oauth/access_token?${qs.toString()}`;
  let res: Response;
  try {
    res = await fetchFn(url);
  } catch (err) {
    throw new MetaApiError(`Meta token exchange failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  let data: { access_token?: string; token_type?: string; expires_in?: number; error?: { message?: string; code?: number } };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    throw new MetaApiError("Meta API returned invalid JSON", 502);
  }
  if (!res.ok || !data.access_token) {
    throw new MetaApiError(data.error?.message ?? `Meta token exchange failed (HTTP ${res.status})`, res.status, data, data.error?.code);
  }
  return { accessToken: data.access_token, tokenType: data.token_type ?? "bearer", expiresIn: data.expires_in };
}

export interface WabaInfo {
  id: string;
  name?: string;
}

export interface WabaPhoneInfo {
  id: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
}

/** List WABAs owned by the client's business portfolio. */
export async function listOwnedWabas(
  businessId: string,
  accessToken: string,
  graphVersion: string,
  fetchFn: FetchFn = fetch,
): Promise<WabaInfo[]> {
  const version = sanitizeVersion(graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(businessId)}/owned_whatsapp_business_accounts?fields=id,name&limit=50`;
  const res = await fetchFn(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const data = (await res.json()) as { data?: WabaInfo[]; error?: { message?: string; code?: number } };
  if (!res.ok) throw new MetaApiError(data.error?.message ?? `Meta API error (HTTP ${res.status})`, res.status, data, data.error?.code);
  return data.data ?? [];
}

/** List phone numbers under a WABA. */
export async function listWabaPhones(
  wabaId: string,
  accessToken: string,
  graphVersion: string,
  fetchFn: FetchFn = fetch,
): Promise<WabaPhoneInfo[]> {
  const version = sanitizeVersion(graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name&limit=50`;
  const res = await fetchFn(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const data = (await res.json()) as { data?: WabaPhoneInfo[]; error?: { message?: string; code?: number } };
  if (!res.ok) throw new MetaApiError(data.error?.message ?? `Meta API error (HTTP ${res.status})`, res.status, data, data.error?.code);
  return data.data ?? [];
}

/** Subscribe your app to a client's WABA so webhooks flow to you. */
export async function subscribeAppToWaba(
  wabaId: string,
  accessToken: string,
  graphVersion: string,
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const version = sanitizeVersion(graphVersion);
  const res = await fetchFn(`https://graph.facebook.com/${version}/${encodeURIComponent(wabaId)}/subscribed_apps`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new MetaApiError(data?.error?.message ?? `Subscribe failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
}

/** Register a phone number for Cloud API (triggers OTP verify for new numbers). */
export async function registerWabaPhone(
  phoneNumberId: string,
  accessToken: string,
  graphVersion: string,
  pin?: string,
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const version = sanitizeVersion(graphVersion);
  const res = await fetchFn(`https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}/register`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...(pin ? { pin } : {}) }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new MetaApiError(data?.error?.message ?? `Register failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
}

/** Fetch display name + number for profile enrichment (best-effort, never fatal). */
export async function fetchPhoneProfile(
  phoneNumberId: string,
  accessToken: string,
  graphVersion: string,
  fetchFn: FetchFn = fetch,
): Promise<{ verifiedName?: string; displayPhoneNumber?: string }> {
  const version = sanitizeVersion(graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}?fields=verified_name,display_phone_number`;
  const res = await fetchFn(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return {};
  const data = (await res.json().catch(() => null)) as { verified_name?: string; display_phone_number?: string } | null;
  if (!data) return {};
  return { verifiedName: data.verified_name, displayPhoneNumber: data.display_phone_number };
}

export async function sendMediaMessage(
  params: SendChatMediaParams,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.phoneNumberId)}/messages`;

  const media: Record<string, unknown> = params.id ? { id: params.id } : { link: params.link };
  if (params.caption) media.caption = params.caption;
  if (params.kind === "document" && params.filename) media.filename = params.filename;

  return postMessagesApi(
    url,
    params.accessToken,
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: params.kind,
      [params.kind]: media,
    },
    fetchFn,
  );
}

// ---------- WhatsApp Flows (static, no data-exchange endpoint) ----------

async function graphWrite(
  url: string,
  accessToken: string,
  body: unknown,
  fetchFn: FetchFn,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new MetaApiError(`Meta request failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errObj = data && typeof data === "object" && "error" in data
      ? (data as { error?: { message?: string; code?: number } }).error
      : undefined;
    throw new MetaApiError(errObj?.message ?? `Meta API error (HTTP ${res.status})`, res.status, data, errObj?.code);
  }
  return data;
}

async function graphRead(url: string, accessToken: string, fetchFn: FetchFn): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  } catch (err) {
    throw new MetaApiError(`Meta request failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    throw new MetaApiError("Meta API returned invalid JSON", 502);
  }
  if (!res.ok) {
    const errObj = data && typeof data === "object" && "error" in data
      ? (data as { error?: { message?: string; code?: number } }).error
      : undefined;
    throw new MetaApiError(errObj?.message ?? `Meta API error (HTTP ${res.status})`, res.status, data, errObj?.code);
  }
  return data;
}

export interface FlowWriteParams {
  wabaId: string;
  accessToken: string;
  graphVersion: string;
  name: string;
  categories?: string[];
  /** Flow JSON string — with publish:true creates a PUBLISHED flow in one call. */
  flowJson?: string;
  publish?: boolean;
}

export interface FlowRefParams {
  flowId: string;
  accessToken: string;
  graphVersion: string;
}

/** POST /{waba-id}/flows — creates a flow (DRAFT, or PUBLISHED when flowJson+publish given). */
export async function createFlow(params: FlowWriteParams, fetchFn: FetchFn = fetch): Promise<{ id: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.wabaId)}/flows`;
  const body: Record<string, unknown> = {
    name: params.name,
    categories: params.categories?.length ? params.categories : ["OTHER"],
  };
  if (params.flowJson) body.flow_json = params.flowJson;
  if (params.publish) body.publish = true;
  const data = (await graphWrite(url, params.accessToken, body, fetchFn)) as { id?: string };
  if (!data.id) throw new MetaApiError("Meta API returned no flow id", 502, data);
  return { id: data.id };
}

/** GET /{waba-id}/flows — list flows with status. */
export async function listFlows(
  params: Omit<FlowWriteParams, "name" | "categories">,
  fetchFn: FetchFn = fetch,
): Promise<unknown[]> {
  const version = sanitizeVersion(params.graphVersion);
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.wabaId)}` +
    `/flows?fields=id,name,status,categories,validation_errors&limit=100`;
  const data = (await graphRead(url, params.accessToken, fetchFn)) as { data?: unknown[] };
  return Array.isArray(data.data) ? data.data : [];
}

/**
 * POST /{flow-id}/assets — uploads static FLOW_JSON.
 * Per docs the file MUST be multipart/form-data (name=flow.json). A JSON
 * body is rejected with (#100) Invalid parameter.
 */
export async function uploadFlowJson(
  params: FlowRefParams & { flowJson: string },
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.flowId)}/assets`;
  const form = new FormData();
  form.append("file", new Blob([params.flowJson], { type: "application/json" }), "flow.json");
  form.append("name", "flow.json");
  form.append("asset_type", "FLOW_JSON");
  let res: Response;
  try {
    res = await fetchFn(url, { method: "POST", headers: { Authorization: `Bearer ${params.accessToken}` }, body: form });
  } catch (err) {
    throw new MetaApiError(`Meta request failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  let data: { success?: boolean; validation_errors?: { message?: string; error?: string }[]; error?: { message?: string; code?: number } } | null = null;
  try {
    data = (await res.json()) as { success?: boolean; validation_errors?: { message?: string; error?: string }[]; error?: { message?: string; code?: number } };
  } catch {
    throw new MetaApiError("Meta API returned invalid JSON", 502);
  }
  if (!res.ok) {
    throw new MetaApiError(data?.error?.message ?? `Meta API error (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
  const errs: { message?: string; error?: string }[] = data?.validation_errors ?? [];
  if (errs.length > 0) {
    throw new MetaApiError(`Flow JSON invalid: ${errs.map((e: { message?: string; error?: string }) => e.message ?? e.error ?? "error").join("; ").slice(0, 800)}`, 422, data);
  }
}

/** GET /{flow-id} — status + validation errors for diagnostics. */
export async function getFlowValidation(
  params: FlowRefParams,
  fetchFn: FetchFn = fetch,
): Promise<unknown> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.flowId)}?fields=id,name,status,validation_errors`;
  return graphRead(url, params.accessToken, fetchFn);
}

/** POST /{flow-id}/publish — publishes a DRAFT flow. */
export async function publishFlow(params: FlowRefParams, fetchFn: FetchFn = fetch): Promise<void> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.flowId)}/publish`;
  await graphWrite(url, params.accessToken, {}, fetchFn);
}

export interface SendFlowParams {
  phoneNumberId: string;
  accessToken: string;
  graphVersion: string;
  to: string;
  flowId: string;
  cta: string;
  flowToken: string;
  headerText?: string;
  bodyText: string;
  footerText?: string;
}

/** Sends an interactive Flow message opening the flow at its first screen.
 * Per current docs only flow_message_version + flow_cta + flow_id/flow_name
 * (+ flow_token) are required; extra keys like navigate_screen are rejected. */
export async function sendFlowMessage(params: SendFlowParams, fetchFn: FetchFn = fetch): Promise<string> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.phoneNumberId)}/messages`;
  return postMessagesApi(
    url,
    params.accessToken,
    {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "interactive",
      interactive: {
        type: "flow",
        ...(params.headerText ? { header: { type: "text", text: params.headerText } } : {}),
        body: { text: params.bodyText },
        ...(params.footerText ? { footer: { text: params.footerText } } : {}),
        action: {
          name: "flow",
          parameters: {
            flow_message_version: "3",
            flow_id: params.flowId,
            flow_cta: params.cta,
            flow_token: params.flowToken,
          },
        },
      },
    },
    fetchFn,
  );
}

// ---------- Instagram API with Unified Login ----------

export interface InstagramAccountInfo {
  id: string;
  username?: string;
  name?: string;
  profilePictureUrl?: string;
}

/**
 * Build the Facebook Login for Business dialog URL for an "API setup with
 * Unified login" configuration. Clients log in with Instagram or Facebook and
 * pick a business portfolio + Instagram account.
 */
export function buildInstagramLoginUrl(params: {
  appId: string;
  configId: string;
  redirectUri: string;
  state: string;
  graphVersion: string;
}): string {
  const version = sanitizeVersion(params.graphVersion);
  const qs = new URLSearchParams({
    client_id: params.appId,
    config_id: params.configId,
    response_type: "code",
    redirect_uri: params.redirectUri,
    state: params.state,
  });
  return `https://www.facebook.com/${version}/dialog/oauth?${qs.toString()}`;
}

/**
 * GET /me/assigned_instagram_accounts — every Instagram account the client
 * shared during Unified Login. One token covers all of them.
 */
export async function listAssignedInstagramAccounts(
  params: { accessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<InstagramAccountInfo[]> {
  const version = sanitizeVersion(params.graphVersion);
  let url: string | undefined =
    `https://graph.facebook.com/${version}/me/assigned_instagram_accounts` +
    `?fields=id,username,name,profile_picture_url&limit=100`;
  const all: InstagramAccountInfo[] = [];
  for (let page = 0; page < 10 && url; page += 1) {
    let res: Response;
    try {
      res = await fetchFn(url, { headers: { Authorization: `Bearer ${params.accessToken}` } });
    } catch (err) {
      throw new MetaApiError(`Meta request failed: ${err instanceof Error ? err.message : "network error"}`, 502);
    }
    const data = (await res.json().catch(() => null)) as {
      data?: Array<{ id?: string; username?: string; name?: string; profile_picture_url?: string }>;
      paging?: { next?: string };
      error?: { message?: string; code?: number };
    } | null;
    if (!res.ok || !data) {
      throw new MetaApiError(data?.error?.message ?? `Meta API error (HTTP ${res.status})`, res.status, data, data?.error?.code);
    }
    for (const a of data.data ?? []) {
      if (a.id) {
        all.push({ id: a.id, username: a.username, name: a.name, profilePictureUrl: a.profile_picture_url });
      }
    }
    url = data.paging?.next;
  }
  return all;
}

/** Best-effort username/name/picture lookup for a customer IGSID (never fatal). */
export async function fetchInstagramProfile(
  params: { igsid: string; accessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<{ username?: string; name?: string; profilePicUrl?: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.igsid)}` +
    `?fields=username,name,profile_pic`;
  try {
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${params.accessToken}` } });
    if (!res.ok) return {};
    const data = (await res.json().catch(() => null)) as { username?: string; name?: string; profile_pic?: string } | null;
    if (!data) return {};
    return { username: data.username, name: data.name, profilePicUrl: data.profile_pic };
  } catch {
    return {};
  }
}

export interface InstagramMediaInfo {
  id: string;
  caption?: string;
  mediaType?: string;
  mediaProductType?: string;
  mediaUrl?: string;
  thumbnailUrl?: string;
  permalink?: string;
}

/**
 * Best-effort post/Reel metadata for the comments inbox. Resolves null on any
 * failure (revoked token, deleted post, missing permission) — never fatal.
 */
export async function fetchInstagramMediaInfo(
  params: { mediaId: string; accessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<InstagramMediaInfo | null> {
  const version = sanitizeVersion(params.graphVersion);
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.mediaId)}` +
    `?fields=id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink`;
  try {
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${params.accessToken}` } });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      id?: string;
      caption?: string;
      media_type?: string;
      media_product_type?: string;
      media_url?: string;
      thumbnail_url?: string;
      permalink?: string;
    } | null;
    if (!data?.id) return null;
    return {
      id: String(data.id),
      caption: data.caption,
      mediaType: data.media_type,
      mediaProductType: data.media_product_type,
      mediaUrl: data.media_url,
      thumbnailUrl: data.thumbnail_url,
      permalink: data.permalink,
    };
  } catch {
    return null;
  }
}

export const INSTAGRAM_MESSAGING_FIELDS =
  "messages,message_reactions,messaging_postbacks,messaging_referral,messaging_seen";
export const INSTAGRAM_DEFAULT_FIELDS = `${INSTAGRAM_MESSAGING_FIELDS},comments`;

/**
 * POST /{ig-user-id}/subscribed_apps — required on Unified Login so the app
 * receives DMs for each shared Instagram account.
 */
export async function subscribeInstagramAccount(
  params: { igUserId: string; accessToken: string; graphVersion: string; fields?: string },
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const version = sanitizeVersion(params.graphVersion);
  const fields = params.fields ?? INSTAGRAM_DEFAULT_FIELDS;
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.igUserId)}/subscribed_apps` +
    `?subscribed_fields=${encodeURIComponent(fields)}`;
  let res: Response;
  try {
    res = await fetchFn(url, { method: "POST", headers: { Authorization: `Bearer ${params.accessToken}` } });
  } catch (err) {
    throw new MetaApiError(`Meta subscribe failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new MetaApiError(data?.error?.message ?? `Subscribe failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
}

/** DELETE /{ig-user-id}/subscribed_apps — called on disconnect. */
export async function unsubscribeInstagramAccount(
  params: { igUserId: string; accessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.igUserId)}/subscribed_apps`;
  let res: Response;
  try {
    res = await fetchFn(url, { method: "DELETE", headers: { Authorization: `Bearer ${params.accessToken}` } });
  } catch (err) {
    throw new MetaApiError(`Meta unsubscribe failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new MetaApiError(data?.error?.message ?? `Unsubscribe failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
}

// ---------- Facebook Pages (Messenger Platform) ----------

export interface FacebookPageInfo {
  id: string;
  name?: string;
  category?: string;
  link?: string;
  pictureUrl?: string;
  /** Page access token — required to send DMs and subscribe webhooks. */
  accessToken?: string;
}

/** Same Facebook Login for Business dialog as Instagram, with the Pages configuration. */
export function buildFacebookLoginUrl(params: {
  appId: string;
  configId: string;
  redirectUri: string;
  state: string;
  graphVersion: string;
}): string {
  return buildInstagramLoginUrl(params);
}

async function fetchPageCollection(
  url: string,
  accessToken: string,
  fetchFn: FetchFn,
): Promise<Array<Record<string, unknown>>> {
  const all: Array<Record<string, unknown>> = [];
  let next: string | undefined = url;
  for (let page = 0; page < 10 && next; page += 1) {
    let res: Response;
    try {
      res = await fetchFn(next, { headers: { Authorization: `Bearer ${accessToken}` } });
    } catch (err) {
      throw new MetaApiError(`Meta request failed: ${err instanceof Error ? err.message : "network error"}`, 502);
    }
    const data = (await res.json().catch(() => null)) as {
      data?: Array<Record<string, unknown>>;
      paging?: { next?: string };
      error?: { message?: string; code?: number };
    } | null;
    if (!res.ok || !data) {
      throw new MetaApiError(data?.error?.message ?? `Meta API error (HTTP ${res.status})`, res.status, data, data?.error?.code);
    }
    all.push(...(data.data ?? []));
    next = data.paging?.next;
  }
  return all;
}

async function fetchPageAccessToken(
  pageId: string,
  accessToken: string,
  graphVersion: string,
  fetchFn: FetchFn,
): Promise<string | undefined> {
  const version = sanitizeVersion(graphVersion);
  try {
    const res = await fetchFn(
      `https://graph.facebook.com/${version}/${encodeURIComponent(pageId)}?fields=access_token`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) return undefined;
    const data = (await res.json().catch(() => null)) as { access_token?: string } | null;
    return data?.access_token;
  } catch {
    return undefined;
  }
}

/**
 * List Pages shared with the app plus a Page access token for each. Unified
 * Login system users expose them on /me/accounts; fall back to
 * /me/assigned_pages for business users that only have the assigned edge.
 */
export async function listAssignedFacebookPages(
  params: { accessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<FacebookPageInfo[]> {
  const version = sanitizeVersion(params.graphVersion);
  const fields = encodeURIComponent("id,name,category,link,access_token,picture{url}");
  const base = `https://graph.facebook.com/${version}`;
  let rows: Array<Record<string, unknown>>;
  try {
    rows = await fetchPageCollection(`${base}/me/accounts?fields=${fields}&limit=100`, params.accessToken, fetchFn);
  } catch {
    rows = [];
  }
  if (rows.length === 0) {
    rows = await fetchPageCollection(`${base}/me/assigned_pages?fields=${fields}&limit=100`, params.accessToken, fetchFn);
  }

  const pages: FacebookPageInfo[] = [];
  for (const row of rows) {
    if (!row?.id) continue;
    const id = String(row.id);
    let pageToken = typeof row.access_token === "string" ? row.access_token : undefined;
    if (!pageToken) pageToken = await fetchPageAccessToken(id, params.accessToken, params.graphVersion, fetchFn);
    const picture = row.picture as { data?: { url?: string } } | undefined;
    pages.push({
      id,
      name: typeof row.name === "string" ? row.name : undefined,
      category: typeof row.category === "string" ? row.category : undefined,
      link: typeof row.link === "string" ? row.link : undefined,
      pictureUrl: picture?.data?.url,
      accessToken: pageToken,
    });
  }
  return pages;
}

export const FACEBOOK_MESSAGING_FIELDS =
  "messages,message_echoes,messaging_postbacks,messaging_referrals,message_reads";
export const FACEBOOK_DEFAULT_FIELDS = `${FACEBOOK_MESSAGING_FIELDS},feed`;

/** POST /{page-id}/subscribed_apps — Page webhook subscription (needs a Page token). */
export async function subscribeFacebookPage(
  params: { pageId: string; pageAccessToken: string; graphVersion: string; fields?: string },
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const version = sanitizeVersion(params.graphVersion);
  const fields = params.fields ?? FACEBOOK_DEFAULT_FIELDS;
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.pageId)}/subscribed_apps` +
    `?subscribed_fields=${encodeURIComponent(fields)}`;
  let res: Response;
  try {
    res = await fetchFn(url, { method: "POST", headers: { Authorization: `Bearer ${params.pageAccessToken}` } });
  } catch (err) {
    throw new MetaApiError(`Meta subscribe failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new MetaApiError(data?.error?.message ?? `Subscribe failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
}

/** DELETE /{page-id}/subscribed_apps — called on disconnect. */
export async function unsubscribeFacebookPage(
  params: { pageId: string; pageAccessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.pageId)}/subscribed_apps`;
  let res: Response;
  try {
    res = await fetchFn(url, { method: "DELETE", headers: { Authorization: `Bearer ${params.pageAccessToken}` } });
  } catch (err) {
    throw new MetaApiError(`Meta unsubscribe failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number } } | null;
    throw new MetaApiError(data?.error?.message ?? `Unsubscribe failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
}

export interface SendFacebookTextParams {
  pageId: string;
  pageAccessToken: string;
  graphVersion: string;
  recipientId: string;
  text: string;
}

/** POST /{page-id}/messages — Send API for Page conversations. */
export async function sendFacebookText(
  params: SendFacebookTextParams,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.pageId)}/messages`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.pageAccessToken}` },
      body: JSON.stringify({
        messaging_type: "RESPONSE",
        recipient: { id: params.recipientId },
        message: { text: params.text },
      }),
    });
  } catch (err) {
    throw new MetaApiError(`Meta request failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  const data = (await res.json().catch(() => null)) as
    | { message_id?: string; error?: { message?: string; code?: number } }
    | null;
  if (!res.ok) {
    throw new MetaApiError(data?.error?.message ?? `Facebook send failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
  if (!data?.message_id) throw new MetaApiError("Facebook did not return a message id", 502, data);
  return String(data.message_id);
}

/** Best-effort Messenger profile lookup for a PSID (never fatal). */
export async function fetchFacebookProfile(
  params: { psid: string; pageAccessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<{ name?: string; firstName?: string; lastName?: string; profilePicUrl?: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const base = `https://graph.facebook.com/${version}/${encodeURIComponent(params.psid)}`;
  // Meta gates profile fields behind Business Asset User Profile Access; some
  // apps get `name` only while the legacy name parts return an error, so try
  // progressively narrower field sets instead of failing the whole lookup.
  const attempts = ["name,first_name,last_name,profile_pic", "name", "first_name,last_name"];
  for (const fields of attempts) {
    try {
      const res = await fetchFn(`${base}?fields=${fields}`, {
        headers: { Authorization: `Bearer ${params.pageAccessToken}` },
      });
      if (!res.ok) continue;
      const data = (await res.json().catch(() => null)) as {
        name?: string;
        first_name?: string;
        last_name?: string;
        profile_pic?: string;
        error?: unknown;
      } | null;
      if (!data || data.error) continue;
      if (data.name || data.first_name || data.last_name || data.profile_pic) {
        return {
          name: data.name,
          firstName: data.first_name,
          lastName: data.last_name,
          profilePicUrl: data.profile_pic,
        };
      }
    } catch {
      // try the next field set
    }
  }
  return {};
}

export interface FacebookPostInfo {
  id: string;
  message?: string;
  permalinkUrl?: string;
  fullPicture?: string;
  postType?: string;
}

export interface FacebookCommentInfo {
  id: string;
  message?: string;
  fromId?: string;
  fromName?: string;
  parentId?: string;
  permalinkUrl?: string;
}

/**
 * GET /{comment-id} — used when the `feed` webhook payload omits user-generated
 * content (comment text) or the fetch needs a backfill for an older entry.
 */
export async function fetchFacebookCommentInfo(
  params: { commentId: string; pageAccessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<FacebookCommentInfo | null> {
  const version = sanitizeVersion(params.graphVersion);
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.commentId)}` +
    `?fields=id,message,from{id,name},created_time,permalink_url,parent{id}`;
  try {
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${params.pageAccessToken}` } });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      id?: string;
      message?: string;
      from?: { id?: string; name?: string };
      permalink_url?: string;
      parent?: { id?: string };
      error?: unknown;
    } | null;
    if (!data || data.error) return null;
    return {
      id: String(data.id ?? params.commentId),
      message: typeof data.message === "string" ? data.message : undefined,
      fromId: data.from?.id ? String(data.from.id) : undefined,
      fromName: data.from?.name,
      parentId: data.parent?.id ? String(data.parent.id) : undefined,
      permalinkUrl: data.permalink_url,
    };
  } catch {
    return null;
  }
}

/** Best-effort Page post metadata for the comments inbox (never fatal). */
export async function fetchFacebookPostInfo(
  params: { postId: string; pageAccessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<FacebookPostInfo | null> {
  const version = sanitizeVersion(params.graphVersion);
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.postId)}` +
    `?fields=id,message,permalink_url,full_picture,type`;
  try {
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${params.pageAccessToken}` } });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      id?: string;
      message?: string;
      permalink_url?: string;
      full_picture?: string;
      type?: string;
    } | null;
    if (!data?.id) return null;
    return {
      id: String(data.id),
      message: data.message,
      permalinkUrl: data.permalink_url,
      fullPicture: data.full_picture,
      postType: data.type,
    };
  } catch {
    return null;
  }
}

/** POST /{comment-id}/comments — public reply to a Page post comment. */
export async function replyToFacebookComment(
  params: { commentId: string; pageAccessToken: string; graphVersion: string; message: string },
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.commentId)}/comments`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${params.pageAccessToken}` },
      body: JSON.stringify({ message: params.message }),
    });
  } catch (err) {
    throw new MetaApiError(`Meta request failed: ${err instanceof Error ? err.message : "network error"}`, 502);
  }
  const data = (await res.json().catch(() => null)) as { id?: string; error?: { message?: string; code?: number } } | null;
  if (!res.ok) {
    throw new MetaApiError(data?.error?.message ?? `Facebook comment reply failed (HTTP ${res.status})`, res.status, data, data?.error?.code);
  }
  if (!data?.id) throw new MetaApiError("Facebook did not return a comment id", 502, data);
  return String(data.id);
}

// ---------- Social publishing (Instagram + Facebook Pages) ----------

export interface InstagramContainerParams {
  igUserId: string;
  accessToken: string;
  graphVersion: string;
  imageUrl?: string;
  videoUrl?: string;
  caption?: string;
  isReel?: boolean;
}

/** POST /{ig-user-id}/media — creates an image or Reels container. */
export async function createInstagramMediaContainer(
  params: InstagramContainerParams,
  fetchFn: FetchFn = fetch,
): Promise<{ id: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.igUserId)}/media`;
  const body: Record<string, unknown> = {};
  if (params.isReel) {
    body.media_type = "REELS";
    body.video_url = params.videoUrl;
    body.share_to_feed = true;
  } else {
    body.image_url = params.imageUrl;
  }
  if (params.caption) body.caption = params.caption;
  if (params.isReel && !params.videoUrl) throw new MetaApiError("Reel video URL is required", 400);
  if (!params.isReel && !params.imageUrl) throw new MetaApiError("Image URL is required", 400);

  const data = (await graphWrite(url, params.accessToken, body, fetchFn)) as { id?: string } | null;
  if (!data?.id) throw new MetaApiError("Instagram did not return a container id", 502, data);
  return { id: String(data.id) };
}

/** GET /{container-id}?fields=status_code,status — container processing state. */
export async function getInstagramContainerStatus(
  params: { containerId: string; accessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<{ statusCode: string; rawStatus?: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url =
    `https://graph.facebook.com/${version}/${encodeURIComponent(params.containerId)}` +
    `?fields=status_code,status`;
  const data = (await graphRead(url, params.accessToken, fetchFn)) as
    | { status_code?: string; status?: string }
    | null;
  return {
    statusCode: String(data?.status_code ?? "").toUpperCase(),
    rawStatus: data?.status,
  };
}

/** POST /{ig-user-id}/media_publish — publishes a finished container. */
export async function publishInstagramContainer(
  params: { igUserId: string; containerId: string; accessToken: string; graphVersion: string },
  fetchFn: FetchFn = fetch,
): Promise<{ id: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.igUserId)}/media_publish`;
  const data = (await graphWrite(
    url,
    params.accessToken,
    { creation_id: params.containerId },
    fetchFn,
  )) as { id?: string } | null;
  if (!data?.id) throw new MetaApiError("Instagram did not return a media id", 502, data);
  return { id: String(data.id) };
}

/** POST /{page-id}/feed — text and/or link post. */
export async function createFacebookFeedPost(
  params: {
    pageId: string;
    pageAccessToken: string;
    graphVersion: string;
    message?: string;
    link?: string;
  },
  fetchFn: FetchFn = fetch,
): Promise<{ id: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.pageId)}/feed`;
  const body: Record<string, unknown> = {};
  if (params.message) body.message = params.message;
  if (params.link) body.link = params.link;
  const data = (await graphWrite(url, params.pageAccessToken, body, fetchFn)) as { id?: string } | null;
  if (!data?.id) throw new MetaApiError("Facebook did not return a post id", 502, data);
  return { id: String(data.id) };
}

/** POST /{page-id}/photos — publishes a photo from a public URL. */
export async function createFacebookPhotoPost(
  params: {
    pageId: string;
    pageAccessToken: string;
    graphVersion: string;
    url: string;
    caption?: string;
  },
  fetchFn: FetchFn = fetch,
): Promise<{ id: string; postId?: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.pageId)}/photos`;
  const body: Record<string, unknown> = { url: params.url, published: true };
  if (params.caption) body.caption = params.caption;
  const data = (await graphWrite(url, params.pageAccessToken, body, fetchFn)) as
    | { id?: string; post_id?: string }
    | null;
  if (!data?.id) throw new MetaApiError("Facebook did not return a photo id", 502, data);
  return { id: String(data.id), postId: data.post_id ? String(data.post_id) : undefined };
}

/** POST /{page-id}/videos — publishes a video from a public URL. */
export async function createFacebookVideoPost(
  params: {
    pageId: string;
    pageAccessToken: string;
    graphVersion: string;
    fileUrl: string;
    description?: string;
  },
  fetchFn: FetchFn = fetch,
): Promise<{ id: string }> {
  const version = sanitizeVersion(params.graphVersion);
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.pageId)}/videos`;
  const body: Record<string, unknown> = { file_url: params.fileUrl };
  if (params.description) body.description = params.description;
  const data = (await graphWrite(url, params.pageAccessToken, body, fetchFn)) as { id?: string } | null;
  if (!data?.id) throw new MetaApiError("Facebook did not return a video id", 502, data);
  return { id: String(data.id) };
}
