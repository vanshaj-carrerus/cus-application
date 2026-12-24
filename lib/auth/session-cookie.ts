import type { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";

export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

/** Whether the visitor reached us over HTTPS (the reverse proxy says so in x-forwarded-proto). */
export function cameOverHttps(req: NextRequest): boolean {
  return (req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "")).split(",")[0].trim() === "https";
}

/** Puts a signed session on the response. Shared by sign-in and by accepting an invite or a password reset. */
export function setSessionCookie(res: NextResponse, req: NextRequest, token: string) {
  res.cookies.set(env.authCookieName, token, {
    httpOnly: true,
    // Secure whenever the visitor reached us over HTTPS. Tying it to NODE_ENV alone meant a production server reached over
    // plain http silently dropped the cookie, so every login looked like it did nothing.
    secure: cameOverHttps(req),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}
