import type { Server } from "http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";

let server: Server;
let base: string;

beforeAll(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not bind test server");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("public API surface", () => {
  it("serves the docs page without auth", async () => {
    const res = await fetch(`${base}/api/public/docs`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("UnifyLead Public API");
  });

  it("serves the OpenAPI document", async () => {
    const res = await fetch(`${base}/api/public/openapi.json`);
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { openapi?: string; paths?: Record<string, unknown> };
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths?.["/messages/template"]).toBeTruthy();
  });

  it("serves the Postman collection", async () => {
    const res = await fetch(`${base}/api/public/postman.json`);
    expect(res.status).toBe(200);
    const collection = (await res.json()) as { info?: { schema?: string }; item?: unknown[] };
    expect(collection.info?.schema).toContain("v2.1.0");
    expect(Array.isArray(collection.item)).toBe(true);
  });

  it("requires an API key on tenant endpoints", async () => {
    const res = await fetch(`${base}/api/public/v1/me`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("API_KEY_REQUIRED");
  });

  it("rejects dashboard JWTs on the public API", async () => {
    const res = await fetch(`${base}/api/public/v1/me`, {
      headers: { Authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig" },
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("INVALID_API_KEY");
  });

  it("keeps key management behind dashboard auth", async () => {
    const res = await fetch(`${base}/api/v1/api-keys`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("UNAUTHORIZED");
  });

  it("rejects non-key credentials on key management", async () => {
    const res = await fetch(`${base}/api/v1/api-keys`, {
      headers: { Authorization: "Bearer ul_live_0123456789abcdefgh_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    });
    // Invalid/unknown key is not a JWT, so dashboard auth rejects it as unauthorized.
    expect(res.status).toBe(401);
  });
});

describe("internal OTP endpoint", () => {
  it("is not listed in the public OpenAPI document", async () => {
    const res = await fetch(`${base}/api/public/openapi.json`);
    const spec = (await res.json()) as { paths?: Record<string, unknown> };
    const paths = Object.keys(spec.paths ?? {});
    expect(paths).not.toContain("/otp");
    expect(paths).not.toContain("/internal/otp");
  });

  it("rejects invalid phone/otp before resolving the sender key", async () => {
    const res = await fetch(`${base}/api/internal/otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "not-a-phone", otp: "12" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("VALIDATION_ERROR");
  });
});