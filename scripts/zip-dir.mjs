// Zips a folder with plain Node (no `zip` / PowerShell needed), so the extension zips build the same on a Windows PC and a Linux server.
import JSZip from "jszip";
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import path from "node:path";

export async function zipDir(dir, out) {
  const zip = new JSZip();
  const walk = (current, prefix) => {
    for (const name of readdirSync(current)) {
      const full = path.join(current, name);
      if (statSync(full).isDirectory()) walk(full, `${prefix}${name}/`);
      else zip.file(`${prefix}${name}`, readFileSync(full));
    }
  };
  walk(dir, "");
  writeFileSync(out, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}
