import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api/handler";

export const runtime = "nodejs";

/** The all-portal agent extension, built by `npm run build:agent`. */
const ZIP = path.join(process.cwd(), "storage", "helper", "CUS-Agent-Extension.zip");

export const GET = withAuth(async () => {
  try {
    await stat(ZIP);
  } catch {
    return NextResponse.json({ error: "The agent extension has not been built on this server yet. Ask whoever runs the server to run: npm run build:agent" }, { status: 404 });
  }
  const bytes = await readFile(ZIP);
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="CUS-Agent-Extension.zip"', "Cache-Control": "no-store" },
  });
}, "assist:use");
