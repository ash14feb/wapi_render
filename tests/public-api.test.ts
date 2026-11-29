import { describe, expect, it } from "vitest";
import { isApiKeyFormat, isApiKeyScope } from "../src/services/api-keys/api-key.service";
import { publicSendTemplateSchema } from "../src/validators/public.validator";

const validKey = `ul_live_${"a".repeat(18)}_${"A".repeat(43)}`;

describe("api key format", () => {
  it("accepts ul_live_ / ul_test_ keys", () => {
    expect(isApiKeyFormat(validKey)).toBe(true);
    expect(isApiKeyFormat(`ul_test_${"a".repeat(18)}_${"b".repeat(43)}`)).toBe(true);
  });

  it("rejects JWTs, wrong prefixes and wrong lengths", () => {
    expect(isApiKeyFormat("eyJhbGciOiJIUzI1NiJ9.payload.sig")).toBe(false);
    expect(isApiKeyFormat(`ul_prod_${"a".repeat(18)}_${"b".repeat(43)}`)).toBe(false);
    expect(isApiKeyFormat(`ul_live_${"a".repeat(17)}_${"b".repeat(43)}`)).toBe(false);
    expect(isApiKeyFormat(`ul_live_${"a".repeat(18)}_${"b".repeat(42)}`)).toBe(false);
  });

  it("recognizes only declared scopes", () => {
    expect(isApiKeyScope("messages:send")).toBe(true);
    expect(isApiKeyScope("contacts:write")).toBe(true);
    expect(isApiKeyScope("admin:everything")).toBe(false);
  });
});

describe("publicSendTemplateSchema", () => {
  const base = { to: "919986439557", templateName: "hello_world" };

  it("accepts a template with no variables or attachment", () => {
    expect(publicSendTemplateSchema.safeParse(base).success).toBe(true);
  });

  it("accepts body variables", () => {
    const parsed = publicSendTemplateSchema.safeParse({ ...base, variables: ["Asha", "ORD-1"] });
    expect(parsed.success).toBe(true);
  });

  it("accepts media headers by link or id", () => {
    expect(
      publicSendTemplateSchema.safeParse({
        ...base,
        headerMedia: { type: "image", link: "https://cdn.example.com/a.jpg" },
      }).success,
    ).toBe(true);
    expect(
      publicSendTemplateSchema.safeParse({
        ...base,
        headerMedia: { type: "document", id: "123456" },
      }).success,
    ).toBe(true);
  });

  it("rejects media headers without link or id", () => {
    expect(
      publicSendTemplateSchema.safeParse({ ...base, headerMedia: { type: "image" } }).success,
    ).toBe(false);
  });

  it("rejects non-E.164 recipients", () => {
    expect(publicSendTemplateSchema.safeParse({ ...base, to: "12/34" }).success).toBe(false);
  });
});