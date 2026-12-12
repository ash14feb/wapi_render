import fs from "fs";
import path from "path";
import { Router } from "express";
import { openApiDocument } from "../docs/openapi";

const DOCS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>UnifyLead Public API</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; line-height: 1.55; margin: 0; padding: 2rem 1.25rem; max-width: 860px; margin-inline: auto; }
  h1 { font-size: 1.6rem; margin: 0 0 .25rem; }
  h2 { font-size: 1.15rem; margin: 2rem 0 .5rem; border-bottom: 1px solid #8884; padding-bottom: .3rem; }
  p, li { font-size: .95rem; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .875rem; }
  code { background: #8882; padding: .1rem .3rem; border-radius: 4px; }
  pre { background: #8881; border: 1px solid #8884; border-radius: 8px; padding: .9rem 1rem; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: .875rem; }
  th, td { text-align: left; padding: .45rem .5rem; border-bottom: 1px solid #8884; vertical-align: top; }
  .muted { opacity: .75; }
  .tag { display: inline-block; font-size: .7rem; font-weight: 700; padding: .1rem .4rem; border-radius: 4px; background: #8883; margin-right: .35rem; }
</style>
</head>
<body>
<h1>UnifyLead Public API</h1>
<p class="muted">WhatsApp template messaging for your workspace. Version 1.0.0.</p>

<h2>Base URL</h2>
<pre>https://unifylead.com/api/public/v1</pre>

<h2>Authentication</h2>
<p>Create a key in <strong>Settings → API Keys</strong> (OWNER/ADMIN only). Send it on every request:</p>
<pre>Authorization: Bearer ul_live_xxxxxxxxxxxxxxxxxx_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx</pre>
<p>Keys are server-side credentials. Never embed them in browser code. <code>ul_test_</code> keys behave identically but are intended for staging.</p>

<h2>Send a template message</h2>
<p>No variables, no attachment:</p>
<pre>curl -X POST https://unifylead.com/api/public/v1/messages/template \\
  -H "Authorization: Bearer $UNIFYLEAD_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"to":"919986439557","templateName":"hello_world","language":"en_US"}'</pre>

<p>With body variables (<code>{{1}}</code>, <code>{{2}}</code> in order):</p>
<pre>{
  "to": "919986439557",
  "templateName": "order_update",
  "language": "en_US",
  "variables": ["Asha", "ORD-1042"]
}</pre>
<p class="muted">When the recipient is new, the first body variable (conventionally the customer's name) is saved as the contact's name, and the template name is recorded as the contact's source in the Audience Directory.</p>

<p>With an image/video/document header:</p>
<pre>{
  "to": "919986439557",
  "templateName": "product_launch",
  "language": "en_US",
  "headerMedia": { "type": "image", "link": "https://cdn.example.com/launch.jpg" }
}</pre>
<p>For a private file, upload it first and pass the returned id:</p>
<pre>curl -X POST https://unifylead.com/api/public/v1/media \\
  -H "Authorization: Bearer $UNIFYLEAD_API_KEY" \\
  -F "file=@launch.jpg"
# => { "success": true, "data": { "mediaId": "1234567890", ... } }
# then: "headerMedia": { "type": "image", "id": "1234567890" }</pre>
<p class="muted">A template is required to start a conversation. Free-form text is only allowed by Meta within 24 hours of the customer's last message.</p>

<h2>Endpoints</h2>
<table>
  <tr><th>Method</th><th>Path</th><th>Scope</th><th>Purpose</th></tr>
  <tr><td>GET</td><td><code>/me</code></td><td>—</td><td>Workspace + key info</td></tr>
  <tr><td>GET</td><td><code>/numbers</code></td><td><code>whatsapp:read</code></td><td>Connected WhatsApp numbers</td></tr>
  <tr><td>GET</td><td><code>/templates</code></td><td><code>templates:read</code></td><td>Synced template names/languages</td></tr>
  <tr><td>POST</td><td><code>/messages/template</code></td><td><code>messages:send</code></td><td>Send a template</td></tr>
  <tr><td>POST</td><td><code>/media</code></td><td><code>media:write</code></td><td>Upload an attachment</td></tr>
  <tr><td>GET</td><td><code>/conversations</code></td><td><code>conversations:read</code></td><td>List conversations</td></tr>
  <tr><td>GET</td><td><code>/conversations/{id}/messages</code></td><td><code>conversations:read</code></td><td>Read messages</td></tr>
  <tr><td>GET</td><td><code>/analytics/summary</code></td><td><code>analytics:read</code></td><td>Workspace counters</td></tr>
  <tr><td>GET / POST</td><td><code>/contacts</code></td><td><code>contacts:read/write</code></td><td>List / create contacts</td></tr>
  <tr><td>PUT / DELETE</td><td><code>/contacts/{id}</code></td><td><code>contacts:write</code></td><td>Update / delete a contact</td></tr>
</table>

<h2>Response envelope</h2>
<pre>{ "success": true, "data": { ... } }
{ "success": false, "error": { "code": "INVALID_API_KEY", "message": "..." } }</pre>
<p>Common codes: <code>API_KEY_REQUIRED</code>, <code>INVALID_API_KEY</code>, <code>INSUFFICIENT_SCOPE</code>, <code>VALIDATION_ERROR</code>, <code>WHATSAPP_ACCOUNT_NOT_FOUND</code>, <code>WHATSAPP_SEND_FAILED</code>, <code>CONTACT_OPTED_OUT</code>, <code>RATE_LIMITED</code>.</p>

<h2>Pagination</h2>
<p>Lists return <code>{ items, nextCursor }</code>. Pass <code>?cursor=&lt;nextCursor&gt;&amp;limit=25</code> for the next page.</p>

<h2>Rate limits</h2>
<p>120 requests per minute per key. Exceeding it returns <code>429 RATE_LIMITED</code>.</p>

<h2>OpenAPI</h2>
<p>Machine-readable spec: <a href="/api/public/openapi.json">/api/public/openapi.json</a> (import into Postman or Insomnia).</p>

<h2>Postman collection</h2>
<p>Download the ready-to-import collection: <a href="/api/public/postman.json">UnifyLead Public API (Tenant)</a>.</p>
<p>After importing, set the <code>apiKey</code> collection variable to your <code>ul_live_...</code> key. The collection covers every endpoint, includes example bodies for variable and media templates, and chains variables (upload media &rarr; mediaId, list conversations &rarr; conversationId, create contact &rarr; contactId).</p>
</body>
</html>`;

/** Public, unauthenticated docs. Not part of the tenant API surface. */
export const publicDocsRouter = Router();

const POSTMAN_FILE = "UnifyLead-Public-API.postman_collection.json";

function findPostmanCollection(): string | null {
  const candidates = [
    path.resolve(__dirname, "../../docs/postman", POSTMAN_FILE),
    path.resolve(process.cwd(), "docs/postman", POSTMAN_FILE),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

publicDocsRouter.get("/openapi.json", (_req, res) => {
  res.type("application/json").send(JSON.stringify(openApiDocument));
});

publicDocsRouter.get("/postman.json", (_req, res) => {
  const file = findPostmanCollection();
  if (!file) {
    res.status(404).type("application/json").send(JSON.stringify({ error: "Postman collection not found" }));
    return;
  }
  res.setHeader("Content-Disposition", `attachment; filename="${POSTMAN_FILE}"`);
  res.type("application/json").send(fs.readFileSync(file, "utf8"));
});

publicDocsRouter.get("/docs", (_req, res) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none';",
  );
  res.type("html").send(DOCS_HTML);
});