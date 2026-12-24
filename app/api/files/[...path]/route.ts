import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { readStoredFile } from "@/lib/storage/fileStorage";
import { canAccessCandidate } from "@/lib/auth/scope";

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
};

export async function GET(_req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { path: segments } = await ctx.params;
  const key = segments.join("/");

  // Files are kept per candidate (proofs/<candidate id>/…): only people who may work on that candidate get them.
  // Anything else in storage belongs to no one in particular, so only super admins do.
  const owner = /^proofs\/([0-9a-f]{24})\/[\w-]+\.\w+$/i.exec(key)?.[1];
  if (owner ? !(await canAccessCandidate(user, owner)) : user.role !== "SUPER_ADMIN") {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }

  try {
    const buffer = await readStoredFile(key);
    const extension = key.split(".").pop() ?? "";
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": CONTENT_TYPES[extension] ?? "application/octet-stream",
        "Content-Disposition": `inline; filename="${key.split("/").pop()}"`,
      },
    });
  } catch {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
}
