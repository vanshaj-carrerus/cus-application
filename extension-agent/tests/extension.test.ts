import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, it } from "node:test";
import { build } from "esbuild";
import { chromium, type BrowserContext } from "playwright";

/**
 * The built extension in a real Chromium: connected from a portal page, started as a supervised run, through search, shortlist, form,
 * the person's approval and the recorded result. The server and the job site are played by this file, at the agent's true speed.
 */

const root = path.resolve(import.meta.dirname, "../..");
const dir = mkdtempSync(path.join(os.tmpdir(), "cus-agent-"));
let context: BrowserContext;
let base = "";
const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
const submitted: string[] = [];

const readBody = async (req: IncomingMessage) => {
  let text = "";
  for await (const part of req) text += part;
  return text;
};
const JOB = (n: number) => `<h1>Java Developer ${n}</h1><p>${"Build services in Java for our customers. ".repeat(10)}</p><form method="post" action="/thanks"><label>Full name <input name="n" required></label><label>Notice period in days <input name="p" required></label><button>Submit application</button></form>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname.startsWith("/api/")) {
    const body = req.method === "POST" ? JSON.parse((await readBody(req)) || "{}") : {};
    calls.push({ path: url.pathname, body });
    const reply: Record<string, unknown> = {
      "/api/agent/profile": { candidate: { name: "Asha Rao", email: "asha@example.com" }, searches: [{ keywords: "java", location: "" }], remoteOnly: false, excludeKeywords: [], appliedIds: {} },
      "/api/agent/run": body.action === "start" ? { runId: "run1" } : { stop: false },
      "/api/agent/triage": { verdicts: [] },
      "/api/agent/answer": { answers: ((body.questions ?? []) as Array<{ id: string }>).map((q) => ({ id: q.id, value: "30" })) },
      "/api/agent/result": { stop: false },
      "/api/agent/resume": { resume: null },
      "/api/agent/decide": body.mode === "extract" ? { jobs: (body.links as Array<{ href: string; text: string }>).filter((l) => l.href.includes("/job/")).map((l) => ({ href: l.href, title: l.text, company: "Acme" })) } : { step: { status: "give_up", reason: "nothing here" } },
    };
    return void res.setHeader("Content-Type", "application/json").end(JSON.stringify(reply[url.pathname] ?? {}));
  }
  if (req.method === "POST") submitted.push(await readBody(req));
  const pages: Record<string, string> = { "/portal": "<h1>Portal</h1>", "/careers": '<main><h1>Open jobs</h1><ul><li><a href="/job/1">Java Developer 1</a></li><li><a href="/job/2">Java Developer 2</a></li></ul></main>', "/job/1": JOB(1), "/job/2": JOB(2), "/thanks": "<h1>Thank you for applying</h1>" };
  res.setHeader("Content-Type", "text/html").end(`<!doctype html><html><body>${pages[url.pathname] ?? ""}</body></html>`);
});

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // Built into a temporary folder: the real dist folder may be loaded in someone's browser.
  const entry = (name: string) => path.join(root, "extension-agent", "src", `${name}.ts`);
  await build({ entryPoints: { background: entry("background"), content: entry("content") }, outdir: path.join(dir, "ext"), bundle: true, format: "iife", platform: "browser", target: "chrome110", tsconfig: path.join(root, "tsconfig.json"), logLevel: "error" });
  cpSync(path.join(root, "extension-agent", "manifest.json"), path.join(dir, "ext", "manifest.json"));
  context = await chromium.launchPersistentContext(path.join(dir, "profile"), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${path.join(dir, "ext")}`, `--load-extension=${path.join(dir, "ext")}`] });
});
after(async () => {
  await context?.close();
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

it("a supervised run sends only what the person approved, and records the decision", { timeout: 60_000 }, async () => {
  const portal = await context.newPage();
  await portal.goto(`${base}/portal`);
  const ask = (message: Record<string, unknown>, reply: string) =>
    portal.evaluate(
      ({ message, reply }) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          setTimeout(() => reject(new Error(`no ${reply}`)), 15_000);
          window.addEventListener("message", (e) => e.data?.source === "cus-agent" && e.data.type === reply && resolve(e.data));
          window.postMessage({ source: "cus-agent-portal", ...message }, location.origin);
        }),
      { message, reply }
    );
  assert.equal((await ask({ type: "PAIR", token: "t" }, "PAIR_RESULT")).ok, true);
  const pong = await ask({ type: "PING" }, "PONG");
  assert.deepEqual([pong.paired, pong.supervises], [true, true]);

  const opened = context.waitForEvent("page");
  const started = await ask({ type: "START", candidateId: "c1", portals: [{ id: "WEB", url: `${base}/careers` }], target: 1, supervised: true }, "START_RESULT");
  assert.equal(started.ok, true, String(started.error));
  const job = await opened;

  const panel = job.locator('[data-cus-agent="review"]');
  await panel.waitFor({ state: "attached", timeout: 40_000 });
  await job.waitForTimeout(500);
  assert.equal(await job.inputValue('input[name="n"]'), "Asha Rao");
  assert.deepEqual(submitted, [], "nothing is sent while the person looks");
  const paused = calls.filter((c) => c.path === "/api/agent/run" && c.body.state === "PAUSED");
  assert.ok(paused.length > 0, "the portal page shows that the run needs a person");

  // A script on the page can't approve: neither by reaching into the panel nor with a made-up click on it.
  assert.equal(await panel.evaluate((h) => h.shadowRoot), null);
  // The panel is closed to scripts, the test included, so its first button is pressed by position, the way a person would.
  const box = (await panel.boundingBox())!;
  if (process.env.SHOT) await job.screenshot({ path: process.env.SHOT });
  const thanks = job.waitForURL("**/thanks", { timeout: 15_000 });
  for (let y = box.y + box.height - 12; y > box.y + 60 && submitted.length === 0; y -= 14) {
    // Upwards from the bottom: stop at the green button, which is the first row.
    const color = await job.screenshot({ clip: { x: box.x + 24, y, width: 1, height: 1 }, type: "png" }).then((png) => job.evaluate(async (b64) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(1, 1).getContext("2d")!;
      c.drawImage(bitmap, 0, 0);
      return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }, png.toString("base64")));
    if (color[1] > 120 && color[0] < 60 && color[2] < 110) {
      await job.mouse.click(box.x + 24, y);
      break;
    }
  }
  await thanks;
  assert.deepEqual(submitted, ["n=Asha+Rao&p=30"]);

  for (let i = 0; i < 60 && !calls.some((c) => c.body.action === "finish"); i++) await portal.waitForTimeout(250);
  const results = calls.filter((c) => c.path === "/api/agent/result").map((c) => c.body);
  assert.equal(results.length, 1, "target 1: one application, then the run ends");
  assert.equal(results[0].outcome, "APPLIED");
  assert.deepEqual(results[0].review, { decision: "APPROVED", corrected: [] });
  assert.equal(calls.find((c) => c.body.action === "start")?.body.supervised, true);
  assert.equal(calls.find((c) => c.body.action === "finish")?.body.state, "DONE");
});
