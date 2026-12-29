# TEST IQ

Self-hosted quality engineering platform. Built in phases; see [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) for what works today.

## Install

You need Docker with Compose (Docker Engine on Linux; on Windows, Docker Engine inside WSL 2 or a compatible desktop application) and Node.js 22.12 or newer for the setup script. Allow about 12 GB of free memory and 25 GB of disk: 6 GB of memory for the local AI, 3 GB for running browsers. A smaller model or no AI needs less, see [installation](docs/deployment/installation.md#local-ai).

```
node scripts/setup.mjs you@example.com "Your Name"
docker compose up -d --build
```

The first command writes `.env` with random secrets and prints a temporary password. Open http://localhost:8080, sign in with it and choose your own.

Do not start the application with `npm start` or `ng serve` in `frontend/`. The sign-in, the API and the database run only in the Docker containers, so the page at http://localhost:4200 stays empty.

Docker Desktop is not open source and needs a paid subscription in larger companies. Docker Engine is Apache-2.0. See [docs/deployment/installation.md](docs/deployment/installation.md).

## Use it in VS Code

`vscode-extension/qa-assistant.vsix` is ready to install: in VS Code open the Extensions view, menu **...**, *Install from VSIX*. Then see [docs/user-guide/vs-code.md](docs/user-guide/vs-code.md).

To build it yourself:

```
cd local-agent && npm ci
cd ../vscode-extension && npm ci && npm run package
```

## Test

```
cd backend && npm ci && npm run build && npm run test:unit
cd ../workers/browser-worker && npm ci && npm run build && npm test
cd ../../local-agent && npm ci && npm test
cd ../tests && npm ci && npx playwright install chromium
cd ../ai-engine && python -m venv .venv && .venv/bin/pip install --require-hashes -r requirements.txt && .venv/bin/pip install pytest && .venv/bin/python -m pytest
node ../scripts/acceptance.mjs
```

The acceptance script installs a separate, disposable copy on port 18080, tests it and removes it. It does not touch your data. The tests of the local AI use a real model, so they take 10 to 20 minutes. The downloaded models stay in the volume `qorvex-acceptance-models` for the next time.

The VS Code extension is tested in a real editor only if `QORVEX_TEST_EDITOR` holds the path of its program, e.g. `/usr/share/code/code`, and the extension is packaged. Otherwise those tests are reported as skipped. They need a desktop, or `xvfb-run` on a server, and the Playwright browsers.

## Layout

| Folder | Content |
| --- | --- |
| `backend/` | NestJS API |
| `frontend/` | Angular application |
| `vscode-extension/` | The extension `qorvex-ai.qa-assistant` |
| `local-agent/` | Runs tests on a tester's computer, started by the extension |
| `ai-engine/` | Python service with LangGraph that talks to the local model |
| `workers/browser-worker/` | Runs Playwright tests, recordings and explorations. The second program in it, `service-worker`, runs API, database and load tests, and the third, `android-worker`, Android tests |
| `workers/browser-worker/` with `infrastructure/docker/api-worker.Dockerfile` | `api-worker`, which runs API tests in Java with Maven |
| `workers/browser-worker/` with `infrastructure/docker/security-worker.Dockerfile` | `security-worker`, which runs OWASP ZAP, Trivy and Gitleaks |
| `framework/` | Template files of the test framework, by approach |
| `rest-framework/` | Template files of the API framework in Java |
| `database/` | SQL migrations and seeds, applied by the `init` job |
| `infrastructure/` | Dockerfiles, nginx, Keycloak realm, PostgreSQL setup |
| `tests/` | Acceptance tests |
| `docs/` | User guide, architecture, database, API, security, deployment, roadmap, licences |
