// Builds the CUS Auto-Apply Agent extension into extension-agent/dist (load it unpacked) and zips it to
// storage/helper/CUS-Agent-Extension.zip, which the portal serves from "Download agent extension".
//   npm run build:agent
import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { zipDir } from "./zip-dir.mjs";
import path from "node:path";

const root = process.cwd();
const dist = path.join(root, "extension-agent", "dist");
const zip = path.join(root, "storage", "helper", "CUS-Agent-Extension.zip");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
mkdirSync(path.dirname(zip), { recursive: true });

await build({
  entryPoints: {
    background: path.join(root, "extension-agent", "src", "background.ts"),
    content: path.join(root, "extension-agent", "src", "content.ts"),
  },
  outdir: dist,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome110",
  tsconfig: path.join(root, "tsconfig.json"),
  logLevel: "warning",
});
copyFileSync(path.join(root, "extension-agent", "manifest.json"), path.join(dist, "manifest.json"));

rmSync(zip, { force: true });
await zipDir(dist, zip);
console.log(`[agent] built ${path.relative(root, dist)} and ${path.relative(root, zip)}`);
