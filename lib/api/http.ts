import type { NextRequest } from "next/server";
import type { z } from "zod";

/** An error whose message is meant for the person: errorToResponse (lib/api/handler.ts) sends it as `{ error }` with this status. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Parses and validates a JSON body, answering 400 with the first problem in words. */
export async function readJson<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(400, "The request body must be JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
    throw new HttpError(400, issue ? `${where}${issue.message}` : "The request isn't valid.");
  }
  return parsed.data;
}

export function clientIp(req: NextRequest): string | undefined {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || req.headers.get("x-real-ip") || undefined;
}

/**
 * The address people reach the app at, for links in emails. APP_URL wins when set (set it in production: otherwise the
 * address comes from the request's Host header). Behind the reverse proxy the forwarded headers give the public address.
 */
export function appBaseUrl(req: NextRequest): string {
  const configured = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.nextUrl.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host") || req.nextUrl.host;
  return `${proto}://${host}`;
}

/** Escapes text for use inside a RegExp (search boxes). */
export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
