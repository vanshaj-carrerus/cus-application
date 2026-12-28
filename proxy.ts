import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { verifySession } from "@/lib/auth/session";

// /forgot-password and /api/auth/forgot: the emailed code is the proof.
// /accept-invite and /api/auth/invite: people opening an invite or password-reset link aren't signed in; the link's token is the proof.
const PUBLIC_PATHS = ["/login", "/api/auth/login", "/api/healthz", "/accept-invite", "/api/auth/invite", "/forgot-password", "/api/auth/forgot"];
// The browser extensions have no login cookie: they call the server from their background worker with
// `Authorization: Bearer <token>`, and each of these routes checks that token itself (withHelperAuth in lib/api/helperAuth.ts).
// A request carrying a Bearer token to one of these prefixes is passed through; the route answers 401 if the token is wrong.
// Routes that need the login cookie (helper/pair, agent/pair, downloads, status) still check it in withAuth, so nothing opens up.
const BEARER_PREFIXES = ["/api/helper/", "/api/agent/"];
const AUTH_COOKIE_NAME = process.env.AUTH_COOKIE_NAME || "recruitai_session";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return NextResponse.next();
  }

  if (BEARER_PREFIXES.some((p) => pathname.startsWith(p)) && /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? "")) {
    return NextResponse.next();
  }

  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const session = token ? await verifySession(token) : null;

  if (!session) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-user-id", session.sub);
  requestHeaders.set("x-user-role", session.role);
  requestHeaders.set("x-user-email", session.email);

  return NextResponse.next({ request: { headers: requestHeaders } });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.png$|.*\\.svg$).*)",
  ],
};
