# Security testing

*Security Testing* in the menu scans websites, APIs, repositories and container images with OWASP ZAP, Trivy and Gitleaks on your TEST IQ server. Admin and Senior Testers see it.

**Scan only what you are allowed to.** An attack on a system without its owner's consent is an offence in most countries.

## 1. Permit an environment

Tab *Permits and rules*, *Permit*. Only an Admin Tester can do this. Write down who agreed, how long it holds, and whether attacks are allowed.

- A permit belongs to one address. If the address of the environment changes, it is not valid any more.
- Production can only be permitted for scans that look at pages.
- Repositories connected in *Git Intelligence* and public container images need no permit, because they are only read.

## 2. Start a scan

| Scan | What it does | Who can start it |
| --- | --- | --- |
| Look at a website | Opens pages through links and reads the answers: missing headers, cookies, old libraries. Sends no attacks and no forms | Admin and Senior Testers. Production: only Admin Testers, after confirming |
| Attack a website | Also fills in forms and sends real attacks, such as SQL injection and cross-site scripting | Senior Testers ask, an Admin Tester approves each scan. Never production |
| Attack an API | The same for every operation of an OpenAPI document | As above |
| Repository | Weak libraries and careless settings on the branch, and keys and passwords in its whole history | Admin and Senior Testers |
| Container image | Weak system packages and libraries | Admin and Senior Testers |

An attack **creates and changes data** and can slow the application down. Use a test environment whose data may be lost.

- *Paths to leave out* are not opened. Pages for signing out are always left out.
- *Header for signing in* sends a stored secret of the environment, such as `Authorization` with `Bearer` before it. It goes only to the permitted address and is masked in the log and in the reports.
- The first repository or image scan fetches the lists of known weaknesses from the internet, which takes some minutes.

## 3. Deal with findings

A finding stays one entry, however often it is found. Its page shows what the scanner said, where, and how to repair it.

| Status | Meaning |
| --- | --- |
| Open, Confirmed, In progress | Somebody has to deal with it |
| Resolved, not verified | Somebody says it is repaired. Say what was done |
| Verified as gone | **A scan** looked again and did not find it. No person can set this |
| Reopened | It was found again, or the accepted risk has run out |
| Risk accepted | An Admin Tester accepts it until a day within one year |
| False positive | The scanner is wrong. Say why |

*Scan again* repeats the scan that found it. For websites and APIs, only findings marked as resolved are verified, and only by a scan of the same kind that was not cut short and did not leave the page out. For repositories and images, everything that is gone is verified. A leaked key stays *Resolved*, because it remains in the history of the repository: withdraw it where it was issued.

*Explain with AI* asks the local AI for an explanation in plain words and a suggested repair. Its answer is a request of its own in *AI Intelligence* and never changes the finding.

## 4. Let it decide

A scan fails while a finding of severity *high* or worse is open. An Admin Tester can change this under *Permits and rules*. Pipelines can contain *look at the website* and *scan the repository*, so a release gate does not pass while such a finding is open. Attacks are not possible in pipelines, because a person approves each one.

*Release readiness* in the [Command Center](command-center.md) and *Security* in *Reports* contain the findings too.

## What it cannot do

- A scan without findings does not prove that a system is safe. Scanners do not understand what your application is meant to do, for example who may see which order.
- Pages behind a sign-in form are reached only if a header is enough to sign in.
- Pages that are built only by JavaScript are not found, because the scan does not use a browser.
- Android apps are not scanned. See the [implementation status](../../IMPLEMENTATION_STATUS.md).
