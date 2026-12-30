import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, it } from "node:test";
import { build, type Plugin } from "esbuild";
import { chromium, type BrowserContext } from "playwright";

/**
 * The built extension in a real Chromium with its POP-UP BLOCKER ON, as in a person's browser (test browsers switch it off, which hid the
 * problem). Naukri tries to open the company's site in every way sites do, the browser refuses each one, and the application must still be
 * sent on the company's site.
 */

const root = path.resolve(import.meta.dirname, "../..");
const dir = mkdtempSync(path.join(os.tmpdir(), "cus-tabs-"));
let context: BrowserContext;
let base = "";
const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
const sent: string[] = [];

/** How each job's page opens the company's site. */
const WAYS: Record<string, string> = {
  "noopener after a request": "fetch('/api/x').then(() => window.open(URL_, '_blank', 'noopener,noreferrer'))",
  "an empty tab that gets its address later": "const w = window.open('', '_blank'); fetch('/api/x').then(() => { w.opener = null; w.location.href = URL_; })",
  "a link made in code": "const a = document.createElement('a'); a.href = URL_; a.target = '_blank'; a.rel = 'noopener'; a.click()",
};
const jobUrl = (n: number) => `http://www.naukri.com/job-listings-full-stack-developer-company-${n}-ahmedabad-30122601234${n}`;
const text = `<p>${"Build web applications with Node and React. ".repeat(10)}</p>`;
const page = (url: URL): string => {
  if (url.hostname === "www.naukri.com") {
    const job = url.pathname.match(/-(\d{12})$/)?.[1];
    if (job) {
      const n = Number(job.slice(-1));
      return `<main><h1>Full Stack Developer</h1>${text}<button id="company-site-button">Apply on company site</button></main><script>const URL_ = "http://company${n}.example/career"; document.getElementById("company-site-button").onclick = () => { ${Object.values(WAYS)[n]}; setTimeout(() => (location.href = "/myapply/saveApply"), 700); };</script>`;
    }
    if (url.pathname.startsWith("/myapply")) return "<title>Apply Confirmation</title><h2>You have been redirected to the company website to complete your application</h2><h3>Jobs you might be interested in</h3>";
    return `<main>${Object.keys(WAYS).map((_, n) => `<div><h2><a href="${jobUrl(n)}">Full Stack Developer</a></h2><a class="comp-name" href="/c">Company ${n}</a><span>4.7</span></div>`).join("")}</main>`;
  }
  if (url.pathname === "/form") return `<h1>${url.search === "?FullStack" ? "Full Stack Developer" : "DotNet Intern"}</h1><form method="post" action="/done"><label>First name <input name="f" required></label><input type="hidden" name="job" value="${url.search.slice(1)}"><button>Submit application</button></form>`;
  if (url.pathname === "/done") return "<h1>Thank you for applying</h1>";
  return `<h1>Join our team</h1>${text}<div><h4>DotNet Intern</h4><a href="/form?DotNet">Apply</a></div><div><h4>Full Stack Developer</h4><a href="/form?FullStack">Apply</a></div>`;
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  let raw = "";
  req.on("data", (d) => (raw += d)).on("end", () => {
    const body = url.pathname.startsWith("/api/") ? JSON.parse(raw || "{}") : {};
    if (url.pathname.startsWith("/api/")) calls.push({ path: url.pathname, body });
    const reply: Record<string, unknown> = {
      "/api/agent/profile": { candidate: { name: "Asha Rao", firstName: "Asha", email: "asha@example.com" }, searches: [{ keywords: "full stack developer", location: "Ahmedabad" }], remoteOnly: false, excludeKeywords: [], appliedIds: {} },
      "/api/agent/run": body.action === "start" ? { runId: "run1" } : { stop: false },
      "/api/agent/triage": { verdicts: [] },
      "/api/agent/result": { stop: false },
      "/api/agent/decide": body.mode === "fit" ? { verdict: { fit: true, score: 90, reason: "matches" } } : body.mode === "verdict" ? { verdict: { final: false, reason: "no proof" } } : { step: { status: "already_applied", reason: "redirected to the company website" } },
    };
    if (url.pathname.startsWith("/api/")) return void res.setHeader("Content-Type", "application/json").end(JSON.stringify(reply[url.pathname] ?? {}));
    res.setHeader("Content-Type", "text/html");
    const at = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (at.hostname === "127.0.0.1") return void res.end("<h1>Portal</h1>");
    if (req.method === "POST") sent.push(`${at.hostname} ${raw}`);
    res.end(`<!doctype html><meta charset="utf-8">${page(at)}`);
  });
});

/** Every address leads to this file's own server, which speaks plain http: nothing here can reach the real sites. */
const plainHttp: Plugin = {
  name: "plain-http",
  setup: (b) => b.onLoad({ filter: /portals\.ts$/ }, (args) => ({ loader: "ts", contents: readFileSync(args.path, "utf8").replaceAll("https://www.naukri.com", "http://www.naukri.com") })),
};

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const entry = (name: string) => path.join(root, "extension-agent", "src", `${name}.ts`);
  await build({ entryPoints: { background: entry("background"), content: entry("content") }, outdir: path.join(dir, "ext"), bundle: true, format: "iife", platform: "browser", target: "chrome110", tsconfig: path.join(root, "tsconfig.json"), logLevel: "error", define: { "Math.random": "__soon" }, banner: { js: "const __soon = () => 0;" }, plugins: [plainHttp] });
  cpSync(path.join(root, "extension-agent", "manifest.json"), path.join(dir, "ext", "manifest.json"));
  context = await chromium.launchPersistentContext(path.join(dir, "profile"), { channel: "chromium", headless: true, ignoreDefaultArgs: ["--disable-popup-blocking"], args: [`--host-resolver-rules=MAP * 127.0.0.1:${(server.address() as AddressInfo).port}`, "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable", `--disable-extensions-except=${path.join(dir, "ext")}`, `--load-extension=${path.join(dir, "ext")}`] });
});
after(async () => {
  await context?.close();
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

it("every company site the browser refuses to open is opened by the extension and applied on", { timeout: 150_000 }, async () => {
  const portal = await context.newPage();
  await portal.goto(`${base}/portal`);
  const ask = (message: Record<string, unknown>, reply: string) =>
    portal.evaluate(
      ({ message, reply }) =>
        new Promise<Record<string, unknown>>((resolve) => {
          window.addEventListener("message", (e) => e.data?.source === "cus-agent" && e.data.type === reply && resolve(e.data));
          window.postMessage({ source: "cus-agent-portal", ...message }, location.origin);
        }),
      { message, reply }
    );
  assert.equal((await ask({ type: "PAIR", token: "t" }, "PAIR_RESULT")).ok, true);
  const count = Object.keys(WAYS).length;
  assert.equal((await ask({ type: "START", candidateId: "c1", portals: [{ id: "NAUKRI" }], target: count }, "START_RESULT")).ok, true);
  const results = () => calls.filter((c) => c.path === "/api/agent/result").map((c) => c.body);
  for (let i = 0; i < 400 && results().length < count && !calls.some((c) => c.body.action === "finish"); i++) await portal.waitForTimeout(250);
  const log = calls.filter((c) => c.body.text).map((c) => c.body.text).join("\n");
  assert.deepEqual(results().map((r) => r.outcome), Array(count).fill("APPLIED"), log);
  assert.deepEqual([...sent].sort(), [0, 1, 2].map((n) => `company${n}.example f=Asha&job=FullStack`), log);
  assert.equal((results()[0].job as { company: string }).company, "Company 0", "the rating is not read as the company or place");
});
