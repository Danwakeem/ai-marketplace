// GitHub App manifest flow: creates a private, repo-scoped agent App on the founder's account with two clicks.
// Usage: node create-app.mjs --repo OWNER/REPO --app APP_NAME [--config CONFIG_NAME] [--port 18700]
//   PUBLIC_URL=https://... (optional) when the page is opened through a tunnel; GitHub redirects there.
// Stores ~/.config/CONFIG_NAME/github-app.json and github-app.pem (0600). Never prints the key.
import http from "node:http";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const slug = args.repo, appName = args.app;
if (!slug || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(slug) || !appName || !/^[A-Za-z0-9._-]+$/.test(appName)) {
  console.error("usage: node create-app.mjs --repo OWNER/REPO --app APP_NAME [--config CONFIG_NAME] [--port 18700]");
  process.exit(2);
}
const config = args.config || slug.split("/")[1];
if (!/^[A-Za-z0-9._-]+$/.test(config)) { console.error("invalid --config"); process.exit(2); }
const PORT = Number(args.port || 18700);
const BASE = (process.env.PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const DIR = join(homedir(), ".config", config);
const KEY = join(DIR, "github-app.pem");
const META = join(DIR, "github-app.json");
const state = randomBytes(16).toString("hex");

if (existsSync(KEY)) { console.error(`refusing: ${KEY} already exists`); process.exit(2); }

const manifest = {
  name: appName,
  url: `https://github.com/${slug}`,
  description: `Agent identity for ${slug}. Repo-scoped; not an admin.`,
  public: false,
  redirect_url: `${BASE}/callback`,
  hook_attributes: { url: "https://example.invalid/unused", active: false },
  default_permissions: { contents: "write", pull_requests: "write", workflows: "write", checks: "read", actions: "read", metadata: "read" },
  default_events: [],
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (body) => `<!doctype html><meta charset="utf-8"><title>Agent GitHub App setup</title>
<style>body{font:16px system-ui;max-width:640px;margin:48px auto;padding:0 20px}button,a.btn{font:inherit;padding:10px 16px;border-radius:8px;background:#4c1d95;color:#fff;border:0;text-decoration:none;cursor:pointer}code{background:#f3f0ff;padding:2px 5px;border-radius:4px}</style>${body}`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE);
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (url.pathname === "/") {
    return res.end(page(`<h1>Create the <code>${esc(appName)}</code> GitHub App</h1>
<p>A private App for agents working on <code>${esc(slug)}</code>: contents, pull requests and workflows (write); checks and actions (read). No admin rights, no webhooks.</p>
<p>Review it on the next page and press <b>Create GitHub App</b>. If the name is taken, edit it there.</p>
<form method="post" action="https://github.com/settings/apps/new?state=${state}">
<input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest))}">
<button type="submit">Continue to GitHub →</button></form>`));
  }
  if (url.pathname === "/callback") {
    if (url.searchParams.get("state") !== state) { res.statusCode = 400; return res.end(page("<h1>State mismatch</h1><p>Start again.</p>")); }
    try {
      const r = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(url.searchParams.get("code"))}/conversions`, {
        method: "POST", headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      });
      if (r.status !== 201) throw new Error(`conversion failed: HTTP ${r.status}`);
      const app = await r.json();
      mkdirSync(DIR, { recursive: true, mode: 0o700 });
      writeFileSync(KEY, app.pem, { mode: 0o600 });
      chmodSync(KEY, 0o600);
      writeFileSync(META, JSON.stringify({ app_id: app.id, slug: app.slug, client_id: app.client_id, owner: app.owner?.login, repo: slug, created_at: app.created_at }, null, 2) + "\n", { mode: 0o600 });
      console.error(`created app id=${app.id} slug=${app.slug}; key saved to ${KEY} (0600)`);
      res.end(page(`<h1>App created ✓</h1><p><code>${esc(app.slug)}</code> (id ${esc(app.id)}). Its key is saved locally with owner-only permissions.</p>
<p>Last step: install it on <b>only</b> <code>${esc(slug)}</code>.</p>
<p><a class="btn" href="https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new">Install →</a></p>
<p>Choose "Only select repositories" → <code>${esc(slug.split("/")[1])}</code>, then tell your agent it's done.</p>`));
      setTimeout(() => server.close(), 500);
    } catch (e) {
      console.error(String(e));
      res.statusCode = 502;
      res.end(page(`<h1>Something went wrong</h1><p>${esc(e.message)}</p><p>Nothing was saved.</p>`));
    }
    return;
  }
  res.statusCode = 404;
  res.end(page("<p>Not found.</p>"));
});
server.listen(PORT, "127.0.0.1", () => console.error(`open ${BASE}/`));
