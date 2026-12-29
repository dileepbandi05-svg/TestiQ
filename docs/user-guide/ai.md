# AI Intelligence

For Admin and Senior Testers. The AI is a language model that runs on your own server. It needs no account and no internet access.

**What it writes is a suggestion.** Nothing becomes a test case, a script or a defect decision before a person accepts it. Models make mistakes, also convincing ones, so read before you accept.

| You want | Where |
| --- | --- |
| Find gaps in a requirement | Requirement, *Review with AI* |
| Test cases for a requirement | Requirement, *Generate test cases*. Choose number and kinds, and add wishes |
| A Playwright script for a test case | Test case, *Write script with AI*. Explore the application first: the script then uses locators that really exist |
| The probable reason for a failed test | Automated run, *Explain failure* |
| Duplicates of a defect, and its probable cause | Defect, *Review with AI* |
| To run tests by describing them | *AI Intelligence*, for example "Run smoke testing for login" |
| Requirements, tests, defects or pages by meaning | *AI Intelligence*, *Search by meaning* |
| What to test first | *AI Intelligence*, *What to test first* |

## Review

Open the request. Each suggestion can be edited, accepted or rejected.

- Accepting creates a **draft** test case or script, marked as suggested by AI. Approve it like any other.
- What the AI originally wrote stays on record, with who decided and when.
- *Evidence from the run* shows quotes from the records of the run. Quotes that do not occur there are removed, and the confidence is then "low".
- *What the model was given* shows its exact input and answer.

## Time

Without a graphics card an answer takes from half a minute to several minutes. Requests are answered one after the other. You can leave the page; the request continues. *Cancel* stops the model.

## What to test first

This list does not come from a language model. It adds points from your records: failed last run, never run, open defects, changed requirements, how often a test failed, priority, and time since the last run. Each test case shows its points. Select test cases to make a test plan.

## What the model sees

Only records of this project that you may see yourself. Text that looks like a password, token or key is replaced first. Do not write real secrets into requirements or defects all the same.
