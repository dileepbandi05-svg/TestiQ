FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY frontend/ ./
RUN npx ng build

FROM nginx:stable-alpine
COPY infrastructure/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY infrastructure/docker/site.conf infrastructure/docker/nginx-https.conf /etc/nginx/
COPY --from=build /src/dist/frontend/browser /usr/share/nginx/html
