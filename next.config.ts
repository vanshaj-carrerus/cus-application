import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // playwright renders the resume PDFs and drives the assist browser; it must be loaded natively, not bundled.
  // pdf-parse pulls in pdfjs-dist, which spins up a worker via a dynamic import
  // Next's bundler can't resolve correctly — opting it out of bundling lets Node's
  // native require() load it instead, which works.
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "playwright", "playwright-core"],
  poweredByHeader: false,
  // proxy.ts runs on every request and buffers the body; the default 10MB cut off big uploads (resumes, run screenshots) silently.
  experimental: { proxyClientMaxBodySize: "30mb" },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
