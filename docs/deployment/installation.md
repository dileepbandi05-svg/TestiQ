# Installation

Verified on Linux with Docker Engine 29 and on Windows 11 with Docker Desktop, there without the local AI. **Not yet verified on macOS.**

1. Install Docker with Compose and Node.js 22.12 or newer.
2. In the project folder run `node scripts/setup.mjs <your email> "<your name>"`. Note the temporary password.
3. Run `docker compose up -d --build`. The first start downloads about 9 GB, including three browsers and the local AI, and takes a while. The application can be used before the AI models have arrived.
4. Check with `docker compose ps -a`: `init` has exited with 0 and the others are healthy.
5. Open http://localhost:8080 and sign in.

Another port: `node scripts/setup.mjs <email> "<name>" 9090`.

| Problem | What to do |
| --- | --- |
| `init` exited with 1 | `docker compose logs init` names the failing step |
| A run stays queued | `docker compose ps browser-worker` and `docker compose logs browser-worker` |
| An Android run says that Android is not started | Open `start-android.cmd` and wait for *Ready*, see [Android testing](../user-guide/android-testing.md) |
| An Android run stays queued | `docker compose ps android-worker` and `docker compose logs android-worker` |
| An API or database run stays queued | `docker compose ps service-worker` and `docker compose logs service-worker` |
| A Java API run stays queued | `docker compose ps api-worker` and `docker compose logs api-worker` |
| A security scan stays queued | `docker compose ps security-worker` and `docker compose logs security-worker` |
| Empty page at http://localhost:4200 | That is the development server. Use http://localhost:8080, which `docker compose` starts |
| *AI Intelligence* says the models are not installed | `docker compose logs ai-models`. The download needs about 3 GB and continues when you run `docker compose up -d` again |
| The AI stops with an error about memory | Use the smaller model, see below |
| Port already in use | Before first start, delete `.env` and run setup again with another port |
| Forgotten first password | It is `BOOTSTRAP_ADMIN_PASSWORD` in `.env` until it is changed at first sign-in |
| Keycloak administration | `docker compose exec keycloak /opt/keycloak/bin/kcadm.sh`, user `admin`, password in `.env` |

Upgrade: replace the files, keep `.env`, run `node scripts/setup.mjs` (adds settings that the new version needs and changes nothing else), then `docker compose up -d --build`. New migrations are applied automatically.

## Testing an application on your own computer

Browsers, API tests and database tests run inside a container, where `localhost` is the container itself. In the environment's address use `http://host.docker.internal:<port>` with Docker Desktop, or your computer's network address with Docker Engine.

Or run the tests from VS Code, which uses the browsers on your computer. There `localhost` works. Add a second environment for it, because the two addresses differ.

## Browser workers

`docker compose up -d --scale browser-worker=3` runs three jobs at the same time. Each worker may use 3 GB of memory and 2 processors; `QORVEX_BROWSER_MEMORY`, `QORVEX_BROWSER_CPUS` and `QORVEX_JOB_MINUTES` in `.env` change the limits.

## Java API worker

`api-worker` runs the Rest Assured tests. It may use 1.2 GB of memory and 2 processors; `QORVEX_API_MEMORY` and `QORVEX_API_CPUS` in `.env` change the limits. Its Java libraries are part of the image, so building it needs access to Maven Central and running it does not.

## Security worker

`security-worker` runs OWASP ZAP, Trivy and Gitleaks. It may use 1.5 GB of memory and 2 processors; `QORVEX_SECURITY_MEMORY` and `QORVEX_SECURITY_CPUS` in `.env` change the limits. The volume `scan-lists` keeps the lists of known weaknesses, about 2 GB. Building the image needs access to github.com. Trivy fetches its lists from the internet.

## Local AI

The AI starts with everything else, because setup writes `COMPOSE_PROFILES=ai` into `.env`. Settings in `.env`:

| Setting | Default | Meaning |
| --- | --- | --- |
| `QORVEX_AI_MODELS` | `qwen3.5-4b` | Models to install, separated by commas: `qwen3.5-4b`, `qwen3.5-2b` |
| `QORVEX_AI_MEMORY` | `6g` | Memory limit of the model server. `4g` is enough for `qwen3.5-2b` |
| `QORVEX_AI_CPUS` | `4` | Processors it may use |

- **Weaker computer:** `qwen3.5-2b` is about twice as fast but makes more mistakes. If both are installed, an Admin Tester chooses in *AI Intelligence*.
- **Another model later:** change `QORVEX_AI_MODELS`, then `docker compose up -d`. Models that are there already are not downloaded again.
- **Without AI:** set `COMPOSE_PROFILES=` (empty), then `docker compose --profile ai down` and `docker compose up -d`. Everything else keeps working.
- **Windows:** Docker in WSL 2 gets only half of the computer's memory unless `.wslconfig` says otherwise.
- **Disk:** the model server's image takes 8.6 GB, the default models 3 GB.

Models come from Docker Hub and are checked against fixed SHA-256 values before use. After that the AI works without internet. Its containers have no route to it.

`docker compose down` stops everything and keeps the data. Adding `-v` deletes all data.

Backup, recovery and HTTPS: [Use in a network](production.md).
