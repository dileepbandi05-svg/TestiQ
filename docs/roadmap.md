# Execution roadmap

The request contains a 10-phase platform and an 8-phase VS Code, Playwright and Appium integration (I1 to I8). They are built as one repository with one execution service. Each integration phase comes right after the platform phase it depends on.

| Step | Platform phase | Integration phase | Why here |
| --- | --- | --- | --- |
| 1 | 1 Foundation | | |
| 2 | 2 QA management | | |
| 3 | 3 Browser automation | I1 Extension, I2 Local agent, I3 Playwright | The extension and agent need an execution service to talk to |
| 4 | 4 Local AI | I5 AI assistant | Same model runtime |
| 5 | 5 API and database testing | | |
| 6 | 6 Android | I4 Appium | Built after step 8, because runs were on hold until 2026-12-24 |
| 7 | 7 Performance, visual, accessibility | | |
| 8 | 8 Git and CI/CD | I7 Git and CI/CD | |
| 9 | 9 Command center | I6 Dashboard synchronisation | The shared execution service itself starts in step 3 |
| 10 | 10 Production readiness | I8 Security and packaging | Backup, recovery, HTTPS and packaging were built in 0.13.0 |
| 11 | Security Testing, asked for with the master prompt of 2026-12-24 | | Uses the pipelines, schedules and notifications of steps 8 and 9 |
| 12 | More for Android: swipe, video, log, crashes, wireless | | Built in 0.14.0 for one device at a time |

What the master prompt asks for and what is still missing: [master-prompt-comparison.md](master-prompt-comparison.md).
