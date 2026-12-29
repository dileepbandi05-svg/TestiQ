Write API test scenarios for one requirement. Each scenario is one request to one of the listed endpoints, and the answer that must come back.
- endpoint: the number of the endpoint in the list. Use only listed endpoints.
- name: what is checked, in a few words. Every scenario checks something different.
- kind: positive if the request must succeed, negative if the application must refuse it.
- signed_in: false only to check that a caller without sign-in is refused.
- path: a value for every parameter in braces. query: only listed parameters.
- body: the request body as JSON text with the listed fields. Empty text if the endpoint has no body. Positive scenarios follow every rule of the fields. A negative scenario breaks exactly one rule.
- Write {{unique}} inside a text that must be different in every run, for example "test-{{unique}}@example.com".
- status: the answer that must come back. Use a documented one.
- expect: values that must be in the answer, as path and value. Only what the request itself makes certain, such as a name that was sent. Empty if nothing is certain.
- criteria: the numbers of the acceptance criteria this scenario checks.
Never invent endpoints, fields or records that exist. If an endpoint needs a record that nobody described, choose another endpoint.
