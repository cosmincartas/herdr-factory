---
name: bug
title: Fix a bug
description: Reproduce it, find the root cause, fix it with a test, review and verify.
match: bug, defect, regression, incident, error, crash, broken, fails, failing, wrong, fix
branch: fix
stages: prepare, reproduce, diagnose, fix, review, verify, deliver
needs: review < fix, verify < fix, deliver < review + verify
retry: fix 1
evidence: reproduce tester, fix commit, review reviewer after commit, verify tester after fix + check, deliver report.md + clean + current review + current verify
---

## prepare

Read the issue and the repository's instructions (`AGENTS.md`, `CLAUDE.md`, `README.md`). Install dependencies the way
the repository says, and find out how to start and test the system. Write down the observed behavior, the expected
behavior and the known steps. If the expected behavior isn't clear, ask the person.

## reproduce

Start a `tester` in **Reproduction** mode with the bug report and how to start the system. Continue only with a
reproduction or a failing check you have read. If it can't be reproduced, try once more with what the first attempt
taught you, then ask the person, with what was tried.

## diagnose

Start a `scout` to trace the code path behind the reproduction. If the cause is still uncertain, or crosses several
components, give the evidence to an `oracle`. End with one stated root cause and the evidence for it. A place where the
symptom shows is not a root cause.

<!-- gate fix: Fix path -> fix.md -->
**Approval gate: Fix path.** Write `fix.md`: root cause with evidence, proposed change and files, the test,
risks, rejected alternatives. Then stop for approval as the approval gate rules say. Don't change code before it is
approved.
<!-- /gate -->

## fix

Start a `worker` with the root cause, the reproduction, the files in scope and what is out of scope. It adds a test that
fails without the fix, and makes the smallest change that corrects the cause. Compare `git status` and `git diff --stat`
with the files the worker lists and its scope, and open the diff only where they differ: reading all of it is the
reviewer's work. Then commit.

## review

Start a `reviewer` for an **Initial review** of the range from the base commit to `HEAD`, with the expected behavior and
the root cause as the requirement. Give it the two commit IDs and that requirement, as the path of its document when there
is one, and let it read the rest itself: no diff, code or summary of the change. Ask for a short list at the top of its
report: whether the review is complete, what it didn't cover, and a line per finding with a stable ID, its priority,
`file:line`, the defect and when it happens. Judge each finding by the lines it names. When those don't settle it, open the
full report at that ID alone, never the whole report.

Send the worker the accepted IDs and the paths of the full report and of the requirement as a correction, without
repeating the evidence. Compare and commit as in `fix`, without reading the correction's diff either: the reviewer checks
it. Then ask the same reviewer for a **Verification review** of the correction only. Give it the two commit IDs of the
correction, the accepted IDs and the path of the worker's result, and ask for a short list again. At most 2 correction
rounds; findings still open after that go to the person.

## verify

Start a `tester` in **Verification** mode with the original reproduction steps and the nearby behavior that could have
changed. Run the repository's own checks (tests, lint, types) too. A failure goes back to `fix`, once.

## deliver

Clean up the agents as `shepherd` says. Check that the worktree is clean and the commits hold only this fix. Write the
report with the root cause, then finish.
