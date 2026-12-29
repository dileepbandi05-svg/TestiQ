# API tests in Java with Rest Assured. Same source as the browser worker, with Java and Maven instead of the browsers.
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY workers/browser-worker/package.json workers/browser-worker/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY workers/browser-worker/ ./
RUN npm run build && npm prune --omit=dev --no-fund --no-audit

FROM maven:3.9-eclipse-temurin-17 AS java
RUN useradd --create-home pwuser
# Every library that a test can use is in the image, so a run needs no internet. One real run of Maven fetches them all:
# the tests in it cannot pass without an application, and the second line proves that nothing is missing.
WORKDIR /warm/api
COPY rest-framework/core/ ./
COPY rest-framework/bdd/ ./
COPY infrastructure/docker/warm-suite.xml ./suites/all.xml
RUN sed -i -e '/<!-- bdd -->/{r dependencies.xml' -e 'd}' pom.xml \
 && mvn -B -ntp -q -Dmaven.repo.local=/opt/m2 -Dmaven.test.failure.ignore=true test \
 && mvn -o -B -ntp -q -Dmaven.repo.local=/opt/m2 -Dmaven.test.failure.ignore=true clean test 2>&1 | tail -5; \
    test -d target/allure-results && chmod -R a+rX /opt/m2

FROM maven:3.9-eclipse-temurin-17
RUN useradd --create-home pwuser
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=java /opt/m2 /opt/m2
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
COPY workers/browser-worker/package.json ./
RUN install -d -m 755 /work
ENTRYPOINT []
CMD ["node", "dist/java/main.js"]
