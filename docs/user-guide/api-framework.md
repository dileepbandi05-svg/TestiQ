# API automation in Java

For Admin and Senior Testers. API tests written in Java with **Rest Assured, TestNG and Maven**. They run in the dashboard and in VS Code, and their results are what Rest Assured really received.

For API tests without code, see [API and database testing](api-and-database-testing.md). A project can use both.

## Start

1. **API Automation, Set up the framework.** Cucumber feature files are a separate choice and off by default.
2. **Import OpenAPI**, if your API has such a document (JSON or YAML). TEST IQ lists its endpoints.
3. **Generate tests.** For the endpoints you choose, TEST IQ writes endpoint and service classes, models, valid request bodies, JSON schemas and scenarios. Nothing is written twice, and your own files are never changed.
4. Read the new files under *Automation*, then approve them. New tests are drafts, and the server runs only approved ones.
5. **Run tests**, and choose the environment and a suite.

## The files

Everything is one Maven project in the folder `api/`. Below `src/test/`:

| Folder | Holds |
| --- | --- |
| `java/framework/` | Shared code of TEST IQ. Not editable; when there is a newer version, the page offers **Update them** |
| `java/endpoints/`, `java/services/` | The addresses of the API, and a method for each call |
| `java/models/` | Requests and answers as Java records |
| `java/keywords/` | Your own keywords |
| `java/tests/` | The tests. Class names end in `Test` |
| `resources/config/environments.json` | Settings for each environment, by its name. `default` applies to all. No passwords |
| `resources/data/`, `schemas/`, `keywords/`, `features/` | Test data, JSON schemas, keyword tables, feature files |

`api/suites/` holds the TestNG suites. TEST IQ writes them.

## A test

```java
public class OrdersTest extends ApiTest {
  @Test(description = "An order can be read again [TC-12]", groups = {"smoke", "functional"})
  public void readsAnOrder() {
    Call.to(Endpoint.post("/orders"))
        .body(Payload.from("data/order.json").set("quantity", 2))
        .send().status(201).save("id", "id");
    Call.to(Endpoint.get("/orders/{orderId}")).path("orderId", "{{id}}")
        .send().status(200).field("quantity", 2).schema("schemas/order.json").under(2000);
  }
}
```

- `save` keeps a value of an answer, and later requests use it as `{{name}}`. Each test has its own values, so tests can run at the same time.
- `{{username}}` and `{{password}}` are the test account of the environment.
- `raw()` gives Rest Assured's own response for everything else.
- `TC-12` in the description sends the result to the history of that test case.

## Data and keywords

`TestData.csv("data/orders.csv")` and `TestData.json("data/orders.json", Order.class)` feed a data provider of TestNG. Every row is a test of its own.

A keyword table needs no Java:

```
test,groups,keyword,target,value
An order can be read,smoke,send,GET /orders/{orderId},
```

Keywords: send, path, query, header, body, auth, status, field, has, contains, header is, schema, under, save. A mistake in the table is reported with its row before anything is sent.

## Sign-in

Set `auth` in `config/environments.json`. The values come from the environment in TEST IQ (*Projects*, *Environments*, *Secrets*), never from a file.

| `type` | Uses |
| --- | --- |
| `none` | Nothing |
| `basic` | The test account |
| `bearer` | A token, in the secret named by `secret` |
| `apiKey` | A key in a `header`, from `secret` |
| `login` | Signs in with the test account at `path` and takes the value `token` from the answer |
| `oauth2` | The same with the secrets `client_id` and `client_secret` |

`Call.withoutAuth()` and `Call.auth(...)` change it for one request.

## Suites and runs

The suites are smoke, sanity, functional, negative and regression. A test belongs to those in its `groups`. The number of tests at the same time is a setting of the framework.

A run shows every test with its requests, answers, status, time and checks, and stores the log and an Allure report as evidence. From a failed test you can ask the AI for the cause, report a defect with everything filled in, or run the failed tests again. Runs can also be started by pipelines and schedules.

## The page API Automation

- **Endpoints:** last answer, average time, calls, answers seen and answers never seen, and the tests and defects of each one.
- **Missing checks and conventions:** tests that check only the status or nothing at all, fixed addresses, tokens in code, fixed waits.
- **Recommended scenarios:** what the OpenAPI document promises and no test has tried, positive and negative. Add them with one click.
- **Ask AI for scenarios:** from requirements and the OpenAPI document. A suggestion becomes a draft only when you accept it.

## Production

In an environment of the kind *Production*:

- Only Admin Testers can start a run, and they have to confirm it.
- Requests that change data (POST, PUT, PATCH, DELETE) are **refused before they are sent**, unless the person allows them for this one run.

This protects against mistakes. It does not stop code that goes around Rest Assured on purpose, so read a script before you approve it.

## In VS Code

You need a JDK, version 17 or newer, and Maven 3.9 or newer on your computer.

| To | Use |
| --- | --- |
| Get the project and its libraries | **TEST IQ: Set Up API Tests** |
| Create a test class | **TEST IQ: Create API Test** |
| Run one test or class | The run button in the Testing view or next to the test |
| Run a suite, or everything | **Run API Suite**, **Run All API Tests** |
| Run approved tests on the server | **Run API Tests on Server** |
| Debug with breakpoints | *Debug Test*. Needs the extension *Debugger for Java* |
| See the Allure report | **Show Allure Report of API Tests**. Asks before it installs Allure |
| Ask the AI for scenarios | **Generate API Scenarios Using AI** |

A failure is shown at its line. Runs appear in the dashboard; debug runs stay on your computer.

## Limits

- The server runs without internet access to Maven, so its tests can use only the libraries that come with the framework.
- One Java run at a time, unless you start more workers.
- The quality of AI scenarios depends on the local model. Every one is checked for form before you see it, not for sense.
