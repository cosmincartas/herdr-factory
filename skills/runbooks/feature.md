---
name: feature
title: Build a feature
description: Agree what done means, design if needed, build with tests, review and verify.
match: feature, story, enhancement, improvement, add, support, implement, allow
default: true
branch: feat
stages: prepare, scope, design, build, review, verify, deliver
needs: review < build, verify < build, deliver < review + verify
optional: design
retry: build 1
evidence: scope criteria.md, build commit, review reviewer after commit, verify tester after build + check, deliver report.md + clean + current review + current verify
---

## prepare

Read the issue and the repository's instructions (`AGENTS.md`, `CLAUDE.md`, `README.md`). Install dependencies the way
the repository says, and find out how to start and test the system. Nothing more: leave the code to the scout.

## scope

Before you open any code, start a `scout` to find where the change belongs, the existing patterns to reuse and what
depends on it. Work from its result. Then write
`criteria.md`: numbered acceptance criteria that can each be observed, and what is out of scope. If the issue
leaves open something that changes what users get, ask the person, with the options; don't choose for them. Small
gaps with an obvious convention: decide, and record the choice there.

<!-- gate specs: Specs -> criteria.md -->
**Approval gate: Specs.** Give `criteria.md` these sections: what gets built, numbered acceptance criteria, choices
made, out of scope. Then stop for approval as the approval gate rules say. Don't design, plan or build before it is approved.
<!-- /gate -->

## design

Skip this stage when the change follows an existing pattern. When there is a real trade-off (a new interface, stored
data, security, several components), ask an `oracle` for a recommendation. Add the decision to `criteria.md`. A change that
is hard to undo, such as a data migration or a public interface, needs the person's yes: ask them.

<!-- gate plan: Implementation plan -> plan.md -->
**Approval gate: Implementation plan.** Never skip this stage in this run. Also when the change follows an
existing pattern, write `plan.md`: approach, tasks with their files, order, how each criterion is checked,
risks. Then stop for approval as the approval gate rules say. Don't build before it is approved.
<!-- /gate -->

## build

Split the work only where parts touch different files. Start a `worker` per part with the criteria it covers, its files
and the patterns to follow, tests included. Workers share the worktree: run them at the same time only when their files
don't overlap. Compare `git status` and `git diff --stat` with the files the worker lists and its scope, and open the diff
only where they differ: reading all of it is the reviewer's work. Then commit.

## review

Start a `reviewer` for an **Initial review** of the range from the base commit to `HEAD` against `criteria.md`. Give it the
two commit IDs and the path of `criteria.md`, and let it read the rest itself: no diff, code or summary of the change.
Ask for a short list at the top of its report: whether the review is complete, what it didn't cover, and a line per
finding with a stable ID, its priority, `file:line`, the defect and when it happens. Judge each finding by the lines it
names. When those don't settle it, open the full report at that ID alone, never the whole report.

Send the worker the accepted IDs and the paths of the full report and of the requirement as a correction, without
repeating the evidence. Compare and commit as in `build`, without reading the correction's diff either: the reviewer checks
it. Then ask the same reviewer for a **Verification review** of the correction only. Give it the two commit IDs of the
correction, the accepted IDs and the path of the worker's result, and ask for a short list again. At most 2 correction
rounds; findings still open after that go to the person.

## verify

Start a `tester` in **Verification** mode with every acceptance criterion as a scenario, and how to start the system. Run
the repository's own checks (tests, lint, types) too. A failure goes back to `build`, once.

## deliver

Clean up the agents as `shepherd` says. Check that the worktree is clean and the commits hold only this feature. Write
the report with the result of each criterion, then finish.
