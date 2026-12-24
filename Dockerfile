# Production image for the CUS app: Next.js server + headless Chromium (resume PDFs) + the two browser-extension zips.
# Build:  docker build -t cus-app .      Run:  see docker-compose.yml and docs/DEPLOYMENT.md
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# `next build` runs the prebuild step first: it bundles both extensions and writes storage/helper/*.zip (what "Download extension" serves).
# NEXT_PUBLIC_* values are inlined at build time, so pass them as build args if you use any.
ARG NEXT_PUBLIC_R2_PUBLIC_URL
ENV NEXT_PUBLIC_R2_PUBLIC_URL=$NEXT_PUBLIC_R2_PUBLIC_URL NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-bookworm-slim AS run
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
# Chromium and the system libraries it needs, installed with the same Playwright version the app uses.
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
RUN npx playwright install --with-deps chromium && rm -rf /var/lib/apt/lists/* && mkdir -p /app/storage/generated /app/storage/helper && chown -R node:node /app/storage /ms-playwright
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/storage/helper ./storage/helper
COPY --from=build /app/next.config.ts /app/tsconfig.json ./
# Only for the one-off `npm run seed` (creates the first admin); the running server does not use these.
COPY --from=build /app/lib ./lib
COPY --from=build /app/scripts ./scripts
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx", "next", "start", "-H", "0.0.0.0", "-p", "3000"]
