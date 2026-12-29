# Dependencies and licences

Exact versions are in the lock files. Licences were read from the installed packages on 2026-12-23. `npm audit` reported 0 known vulnerabilities in everything that is shipped or runs on the server on that day. The packaging tool @vscode/vsce depends on a minimatch version with a moderate advisory; it only runs while the extension is packaged.

## In use

| Component | Version | Licence | Note |
| --- | --- | --- | --- |
| NestJS | 12.7 | MIT | |
| Angular, Angular Material | 22.3 | MIT | |
| TypeScript | 6.0 | Apache-2.0 | Angular 22 does not accept 7 yet |
| pg, helmet, jose, class-validator, class-transformer | lock file | MIT | |
| mysql2 | 3.27 | MIT | Database tests in MySQL and MariaDB. PostgreSQL uses pg |
| pixelmatch, pngjs | 8.0, 7.0 | ISC, MIT | Compare pictures of pages |
| axe-core | 4.14 | MPL-2.0 | Accessibility rules. Copyleft review: weak, for each file. Used unmodified as a separate package, so it places no condition on TEST IQ's own code |
| csv-parse 7, csv-stringify 6, read-excel-file 9, write-excel-file 4 | lock file | MIT | ExcelJS was rejected: known high-severity vulnerabilities in its dependencies |
| pdfkit | 0.21 | MIT | PDF reports |
| Noto Sans and its Indian scripts (fonts) | lock file | OFL-1.1 | Embedded in PDF reports. May be bundled, not sold on its own |
| multer | lock file | MIT | Part of NestJS |
| angular-oauth2-oidc | 22.0 | MIT | |
| Inter (font) | 5.3 | OFL-1.1 | May be bundled, not sold on its own |
| Material Symbols (font) | 0.51 | Apache-2.0 | |
| Playwright | 1.66.1 | Apache-2.0 | Browser automation, and TEST IQ's own tests |
| BullMQ, ioredis, Socket.IO | 6.9, 6.2, 4.8 | MIT | Queue and live updates |
| fflate | 0.8 | MIT | Rewrites traces without the password |
| ws | 8.23 | MIT | Connection between extension and local agent. Its licence text is in the package |
| esbuild, @vscode/vsce | 0.28, 4.1 | MIT | Build and package the extension, not part of it |
| CodeMirror | 6 | MIT | Script editor |
| Valkey | 9.2 | BSD-3-Clause | |
| @cucumber/gherkin, messages, cucumber-expressions | 43.1.2, 35.0.0, 20.2.0 | MIT | Feature files, in projects that use them |
| Allure, allure-playwright | 3.34.1, 3.16.0 | Apache-2.0 | Reports of runs. Google Analytics is removed from them |
| Rest Assured | 7.0.1 | Apache-2.0 | Sends the requests of API tests in Java |
| TestNG | 7.13.0 | Apache-2.0 | Runs them |
| allure-testng, Jackson, Commons CSV | 3.2.0, 2.23.1, 1.14.1 | Apache-2.0 | Their results, JSON and CSV |
| SLF4J (slf4j-nop) | 2.0.20 | MIT | |
| Cucumber for Java | 8.1.0 | MIT | Only in projects that choose feature files |
| Apache Maven and its plugins | 3.9, `api/pom.xml` | Apache-2.0 | Contain Eclipse Sisu (EPL-2.0). Copyleft review: weak, used unmodified as a build tool |
| Eclipse Temurin (Java) | 17, in the image `maven:3.9-eclipse-temurin-17` | GPL-2.0 with Classpath Exception | Copyleft review: runs as a separate, unmodified program. The exception allows any licence for programs that run on it. Whoever passes on a built image must pass on the licence texts too |
| OWASP ZAP | 2.17.1 | Apache-2.0 | Scans websites and APIs. Separate program in the image of the security worker, checked by SHA-256 |
| Trivy | 0.77.0 | Apache-2.0 | Weak libraries, configurations, list of software. As above. Other releases of March 2026 had been tampered with, so the version and checksum are fixed. Its lists of weaknesses have terms of their own, depending on the source |
| Gitleaks | 8.30.1 | MIT | Keys and passwords in repositories. As above |
| Git | Ubuntu 24.04 | GPL-2.0 | Copyleft review: separate, unmodified program in the image of the security worker |
| yaml, @codemirror/lang-java | lock file | ISC, MIT | OpenAPI documents in YAML, colours of Java code |
| Playwright image `v1.66.1-noble` | | Apache-2.0 | Contains the browsers below |
| Chromium, Firefox, WebKit, FFmpeg | in that image | BSD-3-Clause, MPL-2.0, LGPL-2.1 and BSD, LGPL-2.1 | Copyleft review: run as separate, unmodified programs from Microsoft's image, not linked into TEST IQ and not part of its source. Whoever passes on a built worker image must pass on their licence texts too |
| Ollama | 0.40.25 | MIT | Model server, unmodified official image. The image also contains NVIDIA CUDA libraries, which have their own licence from NVIDIA and are used only on computers with such a graphics card |
| LangGraph, FastAPI, Uvicorn, httpx, Pydantic | `ai-engine/requirements.txt` | MIT, MIT, BSD-3-Clause, BSD-3-Clause, MIT | |
| Python | 3.13 | PSF-2.0 | |
| certifi, meteorjson | `ai-engine/requirements.txt` | MPL-2.0 | Copyleft review: weak, for each file. Used unmodified as separate packages, so it places no condition on TEST IQ's own code |
| PostgreSQL 17, pgvector | image pg17 | PostgreSQL licence | |
| Keycloak | 26.8.4 | Apache-2.0 | |
| nginx | stable | BSD-2-Clause | |
| Node.js | 22 | MIT | |

### Models

Not part of the source. Each was checked on its own on 2026-12-23. The files are downloaded at the first start and verified by SHA-256.

| Model | Licence | Source | Use |
| --- | --- | --- | --- |
| Qwen3.5 4B | Apache-2.0 | huggingface.co/Qwen/Qwen3.5-4B | Default |
| Qwen3.5 2B | Apache-2.0 | huggingface.co/Qwen/Qwen3.5-2B | For weaker computers |
| Nomic Embed Text 1.5 | Apache-2.0 | huggingface.co/nomic-ai/nomic-embed-text-v1.5 | Search by meaning |

Transitive packages are MIT, ISC, BSD, 0BSD, Apache-2.0 or BlueOak-1.0.0, except: argparse (PSF-2.0, permissive), caniuse-lite (CC-BY-4.0, build only) and lightningcss (MPL-2.0, build only, unmodified). busboy and streamsearch do not declare a licence in the current format; their licence files are MIT.

Not part of TEST IQ, chosen by the user: VSCodium is MIT. Microsoft's build of Visual Studio Code is free of charge but has a proprietary licence. Test projects use some packages of the browser worker, depending on their framework.

## Planned, to be confirmed when each is added

| Component | Expected licence | Review needed |
| --- | --- | --- |
| SeaweedFS | Apache-2.0 | Evidence is kept in a private Docker volume for now. Object storage is needed once workers run on other machines (Phase 10) |
| Appium, UiAutomator2 driver | Apache-2.0 | Installed on the computer, not part of the package. Android SDK and emulator images have Google's own terms |
| MobSF | GPL-3.0 | Not included. Copyleft; it would run as a separate, unmodified service |
| OWASP Dependency-Track | Apache-2.0 | Not included. Its server needs several GB of memory. TEST IQ keeps its own list of components and exports CycloneDX files for it |
| Nuclei | MIT | Not included. Windows Defender reported its templates as malware on the owner's computer |
| Forgejo | GPL-3.0-or-later | Copyleft; run as a separate, unmodified service |
| Prometheus, OpenSearch | Apache-2.0 | |
| Grafana | AGPL-3.0 | Copyleft; decision needed before use. k6, with the same licence, is not needed: load tests have an engine of their own |
