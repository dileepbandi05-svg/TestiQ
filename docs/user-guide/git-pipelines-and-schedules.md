# Git, pipelines and schedules

For Admin and Senior Testers.

## Connect a repository

**Git Intelligence, Connect repository** (Admin Tester). TEST IQ works with GitHub, GitLab and Azure DevOps, also on a server of your own.

| Host | Repository | Rights of the access token |
| --- | --- | --- |
| GitHub | `owner/repository` | Fine-grained token for this repository: Contents, Pull requests: read. Commit statuses: read and write, only if results are shown there |
| GitLab | `group/repository` | `read_api`, or `api` if results are shown there |
| Azure DevOps | `organisation/project/repository` | Code: read. Code: status, only if results are shown there |

A public repository also works without a token, but is checked every five minutes instead of every minute. Azure DevOps shows changed files only with a token, also in public projects. TEST IQ reads commits, pull requests and the names of changed files. It does not copy your code. The token is stored encrypted and never shown again.

TEST IQ asks the Git host for news. The host does not need to reach your computer.

## See which tests a change concerns

Open a commit or pull request. TEST IQ finds tests in two ways:

- **Tests by file:** rules such as `src/login/** = login`. If a file below `src/login` changes, the browser tests with the tag `login` are listed.
- **Numbers in the message:** `REQ-12`, `TC-3` or `DEF-7` lead to the test cases of that record, and to the scripts and collections linked to them.

Each test says why it is listed. The page also says how many changed files no rule covers, because tests may be missing there. **Run these tests** starts the approved ones.

## Pipelines

**CI/CD Pipelines, New pipeline.** A pipeline runs a set of tests together against one environment: approved browser tests, all or by tag, and collections of API, database, performance or visual tests.

The **release gate** then decides. The run passes if

- every test run came to an end,
- at least the chosen share of tests passed (skipped tests do not count), and
- no critical defect is open, if you chose that.

A pipeline starts by hand, by a schedule, from a CI system, on a new commit, or on a new or changed pull request.

**It tests the environment as it is.** It does not build or deploy your change. For tests of a change, deploy first and then call the pipeline from your CI system.

**Show the result at the Git host** writes the status to the commit. Everyone who can see the commit there sees the name of the pipeline and how many tests passed.

Runs that nobody starts by hand use the rights of the person who saved the pipeline last. If that account is deactivated, someone else has to save it again.

### From a CI system

Open the pipeline and choose **Create token**. Store the token as a secret variable with the name `TEST_IQ_TOKEN`, and copy the step for your CI system. It starts the pipeline, waits, and fails if the gate does not pass. The token can start this one pipeline and read its runs, nothing else.

In a normal installation only this computer reaches TEST IQ, so the CI runner must also run on this computer. Runners in the cloud of GitHub, GitLab or Microsoft cannot reach it.

## Schedules

**Schedules, New schedule.** A schedule starts a pipeline on chosen weekdays at a clock time, or at an interval from 15 minutes to a day.

The computer must be on and awake, and TEST IQ must run. A set time that was missed by more than an hour is left out. If the run before has not finished, the next one is left out too. The list says why.
