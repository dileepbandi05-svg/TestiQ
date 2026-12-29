FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY workers/browser-worker/package.json workers/browser-worker/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY workers/browser-worker/ ./
RUN npm run build && npm prune --omit=dev --no-fund --no-audit

# Contains Chromium, Firefox and WebKit. Its version must match @playwright/test in package.json.
FROM mcr.microsoft.com/playwright:v1.66.1-noble
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
COPY workers/browser-worker/package.json ./
RUN install -d -m 755 /work
CMD ["node", "dist/main.js"]
