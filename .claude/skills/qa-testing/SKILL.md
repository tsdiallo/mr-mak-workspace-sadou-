---
name: qa-testing
description: Acceptance-test a Scrum story after its code review - turn every acceptance criterion into automated tests on the story branch, run them, and write a structured test report. Test files only.
---

# Acceptance testing

The code review is approved. Your job is to prove, with tests that run in the
project's own test command, that each acceptance criterion holds. Mr. Mak runs
that command itself on a clean copy of the branch after you finish and does not
take your word for the result.

## Rules

- Change **test files only**: test folders, `*.test.*`, `*.spec.*`,
  `test_*.py`, `*_test.go`, `*Test.java`, test configs and fixtures. Mr. Mak
  fails the round if any other file changes on the branch.
- Never fix application code to make a test pass. A failing test is the
  result: report it, the story goes back to its developer.
- Commit the tests on the story branch. Do not merge, push to production,
  deploy, or change CI settings.
- Keep tests deterministic: no real payments, emails or production data; fake
  clocks, seeded data, local servers. Use sandbox credentials only if the
  project already provides them.

## Method

1. Read the brief, the story and its acceptance criteria. Read the branch diff
   (`git diff <base>...HEAD`) to see what was built.
2. Write one or more tests per criterion, named after it, in the
   Given / When / Then shape. Cover the main path, one edge case and one error
   case when the criterion implies them.
3. Pick the right level:
   - unit or integration tests in the project's framework by default;
   - end-to-end checks with Playwright or a browser skill or connector when the
     criterion is about what a user sees or clicks;
   - an API connector or a local mock server for external services.
4. Run the project's test command (named in the brief) yourself before
   reporting. Fix your tests, never the code.
5. Note what you could not test and why (needs real credentials, hardware,
   a manual check).

## Report

Write the JSON shape from the brief: `verdict` (`pass` only if every criterion
has at least one passing test and the whole command passes), one entry per
criterion with the test names (`file::test name`) and `passed`, the tools and
connectors you used, and notes. If your sandbox cannot write the report file,
end your reply with the same JSON in a `json` code block. Then reply with one
line: pass or fail.
