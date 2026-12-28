import path from "node:path";
import { after } from "node:test";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";

/** Runs the agent's page code in a real browser (it depends on layout, focus and native controls, which DOM simulators don't have). */

const root = path.resolve(import.meta.dirname, "../..");
let bundles: Map<string, Promise<string>> = new Map();
let browser: Promise<Browser> | undefined;

/** The given modules (paths from the project root), bundled as the page global `T`. */
export function bundle(...modules: string[]): Promise<string> {
  const key = modules.join();
  if (!bundles.has(key)) {
    bundles.set(
      key,
      build({ stdin: { contents: modules.map((m) => `export * from "./${m}";`).join("\n"), resolveDir: root, loader: "ts" }, bundle: true, write: false, format: "iife", globalName: "T", target: "chrome110", tsconfig: path.join(root, "tsconfig.json"), logLevel: "error" }).then((r) => r.outputFiles[0].text)
    );
  }
  return bundles.get(key)!;
}

export const getBrowser = () => (browser ??= chromium.launch());
after(async () => {
  bundles = new Map();
  await (await browser)?.close();
});

/** A page showing `html`, with the modules loaded as `T`. */
export async function pageWith(html: string, ...modules: string[]): Promise<Page> {
  const page = await (await getBrowser()).newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(5_000);
  await page.setContent(`<!doctype html><html><body>${html}</body></html>`);
  await page.addScriptTag({ content: `globalThis.__name ??= (f) => f;` });
  await page.addScriptTag({ content: await bundle(...modules) });
  return page;
}
