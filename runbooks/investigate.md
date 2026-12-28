---
name: investigate
title: Investigate only
description: Answer a question or assess an issue with evidence. Changes no code.
match: spike, question, research, investigate, investigation, analysis, epic, discovery
branch: chore
stages: prepare, gather, analyze, report
optional: analyze
evidence: gather agent, analyze oracle, report report.md + clean + no-commit
---

This runbook changes nothing in the repository: no edits, no commits.

## prepare

Read the issue and the repository's instructions. Write down the exact question, and what an answer must contain
for the person to act on it. If there is no answerable question in the issue, finish with `needs-you`.

## gather

Split the question into independent parts and start one `scout` for each, at most 3. When behavior must be observed and
not read, start a `tester` in **Reproduction** mode. Check the citations that matter most yourself.

## analyze

Give the question and the collected evidence to an `oracle` for a recommendation with its trade-offs. Report the stage
`skipped` when the evidence already answers the question.

## report

Clean up the agents as `shepherd` says. In `report.md`, start with the answer, then the evidence with its sources, what
remains uncertain, and the proposed next step (with the runbook that fits it). Then finish.
