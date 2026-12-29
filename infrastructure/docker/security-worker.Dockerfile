# Security scans. Same source as the browser worker, with OWASP ZAP, Trivy and Gitleaks instead of the browsers.
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY workers/browser-worker/package.json workers/browser-worker/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY workers/browser-worker/ ./
RUN npm run build && npm prune --omit=dev --no-fund --no-audit

# Every scanner is an exact release, checked against the checksum of that release. A scanner reads source code and tokens,
# and releases of Trivy were tampered with for a while in March 2026. A changed file stops the build.
FROM eclipse-temurin:17-jre-noble AS tools
WORKDIR /get
RUN set -e; get() { curl -fsSL --retry 3 -o "$1" "$2"; echo "$3  $1" | sha256sum -c -; }; \
    get zap.tgz https://github.com/zaproxy/zaproxy/releases/download/v2.17.1/ZAP_2.17.1_Linux.tar.gz 422ef5424c291a6ed7154894e83df3f4e6fbad511465c0ceaf0fc47b0eb24a58; \
    get trivy.tgz https://github.com/aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-64bit.tar.gz c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6; \
    get gitleaks.tgz https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz 551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb; \
    mkdir -p /opt/zap; tar xzf zap.tgz -C /opt/zap --strip-components=1; tar xzf trivy.tgz -C /usr/local/bin trivy; tar xzf gitleaks.tgz -C /usr/local/bin gitleaks; \
    rm -rf /opt/zap/plugin/webdriver* /opt/zap/plugin/selenium* /opt/zap/plugin/spiderAjax* /opt/zap/plugin/domxss* /opt/zap/plugin/help* /opt/zap/plugin/hud* /opt/zap/plugin/client* /get/*

FROM eclipse-temurin:17-jre-noble
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends git ca-certificates >/dev/null && rm -rf /var/lib/apt/lists/* && useradd --create-home pwuser
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=tools /opt/zap /opt/zap
COPY --from=tools /usr/local/bin/ /usr/local/bin/
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
COPY workers/browser-worker/package.json ./
RUN install -d -m 755 /work && install -d -o pwuser -g pwuser /cache
CMD ["node", "dist/security/main.js"]
