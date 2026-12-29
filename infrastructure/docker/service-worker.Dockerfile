# API and database tests. Same source as the browser worker, without the browsers.
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY workers/browser-worker/package.json workers/browser-worker/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY workers/browser-worker/ ./
RUN npm run build && npm prune --omit=dev --no-fund --no-audit

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
COPY workers/browser-worker/package.json ./
USER node
CMD ["node", "dist/services/main.js"]
