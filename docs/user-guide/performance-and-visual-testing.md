# Performance, visual and accessibility testing

For Admin and Senior Testers. The tests are collections, like those in [API and database testing](api-and-database-testing.md), and use the address and test account of an environment.

## Load tests

**Performance Testing, New collection, New test.** A load test sends one request again and again, as many users at the same time.

- **Users at the same time:** 1 to 200. Each waits for its answer, pauses, and sends again.
- **Duration:** up to 10 minutes. The users can start one after the other, so that the load grows slowly.
- **Checks** set the limits, for example *95% of answers, ms, is less than 1000* and *Failed requests, %, is less than 1*. A request fails if the status is 400 or higher, or if there is no answer in time.

The run shows the figures next to those of the run before in the same environment, and their course over time.

**Only test systems that you are allowed to load, and tell the people who run them.** A load test can slow down or stop an application. Start with few users. Results depend on the computer that runs TEST IQ: if it is busy itself, times get longer.

A request can use the test account and the secrets of the environment. It cannot use a token from an earlier request.

## Pictures of pages

**Visual Testing, New collection, New test.** A page test opens a page and compares its picture with one that a person approved.

1. The first run fails, because no picture is approved yet. Look at the new one and choose **Approve new picture** if it is right.
2. Later runs pass if the page still looks the same. Otherwise the run shows the approved picture, the new one, and the differences in red.
3. If the change was intended, approve the new picture. If not, choose **Report defect**.

Each environment has its own approved pictures. Under **Parts to cover**, name parts that always differ, such as a date. **Allowed difference** accepts small changes. Differences that nobody can see are ignored.

## Accessibility

The same test can look for barriers, for example pictures without a description or text that is hard to read. Choose from which impact on a problem fails the test. The evidence names each place with an explanation.

An automatic check finds only a part of all barriers. A person still has to try the page with the keyboard and a screen reader.
