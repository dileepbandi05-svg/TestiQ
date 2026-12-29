# API and database testing

For Admin and Senior Testers. First add an environment to the project (Projects, then the project). Its address is the start of every API request, for example `http://staging.example.test`.

## API tests

**API Testing, New collection.** A collection is a list of requests that run in order, in one go. **New test** describes one request:

- **Path** is added to the environment's address, for example `/api/members?active=true`. Never write a full address, so that the test runs in every environment.
- **Sign-in:** *Test account* sends the user name and password of the environment (Basic).
- **Checks** decide whether the test passes. Each test needs at least one. They look at the status, the time in milliseconds, a header, a JSON field such as `items[0].name`, or the whole text.
- **Values for later tests** keep part of the answer. If you keep `access_token` as `accessToken`, a later test can send the header `Authorization` with `Bearer {{accessToken}}`.

A test fails if one of its checks fails, if a value it uses is missing, or if nothing answers. The tests after it still run.

## Values in double braces

| Write | Meaning |
| --- | --- |
| `{{username}}`, `{{password}}` | Test account of the environment |
| `{{apiKey}}` or another name | A secret of the environment |
| `{{accessToken}}` or another name | A value that an earlier test of the same run kept |
| `{{uuid}}`, `{{timestamp}}` | A new unique value, for example for test data |

**Secrets** are at the bottom of the *API Testing* page. An Admin Tester enters them for each environment. They are stored encrypted, are never shown again, and appear as `********` in logs and evidence. Never write a key or password into a test.

## Database tests

An Admin Tester first adds a **database connection** on the *Database Testing* page: PostgreSQL, or MySQL and MariaDB. **Use a database account that can only read.** TEST IQ runs every query in a read-only transaction and undoes it, but the rights of the account are the stronger protection.

A collection names a connection, not a server. Give the connections of all environments the same name, for example `main`, and the same tests run everywhere.

A test is one query with checks on the number of rows, the time, a column of the first row, or a column in every row:

```sql
SELECT state, amount FROM orders WHERE id = {{orderId}}
```

Values in double braces are handed to the database separately from the query, so write them without quotation marks. A check on every row fails if there are no rows. At most 1000 rows are read; use `count(*)` for more.

## Run and read the result

**Run all tests** asks for the environment. A production environment needs an Admin Tester and a confirmation. The page of the run shows each request or query with its checks, what was expected and what came back, and the evidence. **Report defect** fills in a defect. **Run again** repeats the same tests as they are now.

Link a test to a test case, and each result is added to the history of that test case.

## An application or database on your own computer

Tests run inside a container, where `localhost` is the container itself. Use `host.docker.internal` as the server, for example `http://host.docker.internal:3000`. The program must accept connections that do not come from `localhost`.
