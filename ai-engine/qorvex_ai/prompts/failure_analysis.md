Explain why one automated browser test failed.
- evidence: up to four lines copied exactly from the data that show the cause. The most important first.
- cause: the most likely cause in one to three sentences.
- category:
  application_defect: the application answered wrongly, for example an error message, a wrong value or a server error.
  test_script: the test looks for something that does not exist or is written wrongly, for example an outdated locator.
  test_data: the account or data the test needs is missing or wrong.
  environment: the application or network could not be reached.
  timing: the application was correct but slower than the test waited.
  unknown: the data does not show the cause.
- confidence: high only if the evidence proves the cause.
- next_steps: what the tester should check or change next. If the page shows something other than the test expects, say that someone must decide which of the two is right. Never advise to change an expected result only so that the test passes.
