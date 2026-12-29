FROM node:22-bookworm-slim AS build
WORKDIR /src/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY backend/ ./
RUN npm run build && npm prune --omit=dev --no-fund --no-audit

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/backend
COPY --from=build /src/backend/node_modules ./node_modules
COPY --from=build /src/backend/dist ./dist
COPY backend/package.json ./
COPY database/ /app/database/
COPY framework/ /app/framework/
COPY rest-framework/ /app/rest-framework/
# A new volume takes over the owner of this folder.
RUN install -d -o node -g node -m 700 /data/evidence
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
