# The "Ultimate Master Development Prompt" compared with TEST IQ

Compared on 2026-12-24. The owner asked to skip what exists already. *Built now* means version 0.13.0, unless another version is named.

| Asked for | State | Remark |
| --- | --- | --- |
| Sign-in, three roles, projects, environments, audit log | Existed | |
| Requirements, test cases, plans, manual runs, evidence, defects, traceability, reports | Existed | |
| Browser automation, recorder, explorer, framework, locator repair with approval | Existed | |
| API testing with Rest Assured, OpenAPI, collections | Existed | Own collections instead of Bruno |
| Database testing | Existed, reading only | Preparing test data in a database is **not built** |
| Performance: load tests | Existed | Own engine instead of JMeter, at most 200 users for 10 minutes. No long endurance tests |
| Visual and accessibility testing | Existed | |
| Android: tests on an emulator or a phone, app builds, pipelines | Existed | One device at a time |
| Android: wireless connection, swipe, video, device log, detection of crashes | **Built now** (0.14.0) | Pairing was not tried with a real phone |
| Android: several devices and versions at once | **Not built** | Several emulators do not fit into the memory of the owner's laptop |
| iOS | **Not built** | Needs a computer with macOS. TEST IQ does not claim to support it |
| Git, pipelines, release gates, schedules, CI systems | Existed | GitHub, GitLab, Azure DevOps. No Forgejo and no Jenkins of its own; any CI system can start pipelines |
| Local AI | Existed | Off on the owner's laptop because of its memory |
| Command center, notifications, PDF, VS Code extension | Existed | |
| Security: ZAP, passive, active and API scans, permits, approval, findings, retests, report | **Built now** | |
| Security: Trivy for repositories and images, list of software (SBOM) | **Built now** | |
| Security: Gitleaks with the whole history | **Built now** | |
| Security in pipelines, dashboard, VS Code, explanations by AI | **Built now** | AI answers were tested with prepared answers, not with a model |
| Release readiness | **Built now** | Fixed rules instead of AI, so every answer can be checked |
| Backup, recovery, HTTPS, guide for production | **Built now** | |
| Light theme in blue, violet and white, dark theme | **Built now** | |
| Security: Nuclei | **Not built** | Windows Defender reported its templates as malware on the owner's computer. This is probably a false alarm, but the owner decides |
| Security: MobSF for Android apps | **Not built** | GPL-3.0, may run as a separate service. Does not fit next to the rest into the laptop's memory, so it could not be tested |
| Security: Dependency-Track | **Not built** | Same reason. TEST IQ lists components itself and exports CycloneDX files. Weaknesses that become known later are found at the next scan, which can be scheduled |
| Prometheus, Grafana, OpenSearch | **Not built** | Logs: `docker compose logs`. State of the workers: Command Center |
| Multi-factor sign-in, rotation of the encryption key | **Not built** | See the known gaps in [Security](security/security.md) |
