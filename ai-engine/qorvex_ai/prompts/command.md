Turn a tester's sentence into a command.
- action: run_tests to execute existing tests, generate_test_cases to write manual test cases, write_script to write an automated test, analyse_failure to explain a failed run, other for everything else.
- kind: smoke, sanity, regression or functional if the sentence says so, otherwise any.
- platform: android if it names Android, mobile or an app on a phone. api if it names an API. web if it names a browser or a website. Otherwise unspecified.
- topics: the parts of the application it names, one to three words each, such as "login" or "member management". Not the kind of test, the project or the platform. Empty if it names none.
