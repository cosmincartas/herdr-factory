---
name: docs
title: Write or update docs
description: Collect the facts from the source, write, and check every claim.
match: docs, documentation, content, readme, guide, typo, article, page
branch: docs
stages: prepare, research, write, review, deliver
evidence: research scout, write commit, review reviewer after commit, deliver report.md + clean + current review
---

## prepare

Read the issue, the repository's instructions and its writing conventions. Find the pages concerned, and how the docs are
built and checked. Decide who the reader is and what they must be able to do afterwards. If the issue doesn't
say what the page should cover, ask the person.

## research

Start a `scout` to collect the facts the text needs, each with its source. If the facts live in another repository or
only in people's heads, ask the person, with the list of what is missing. Never fill a gap with a guess.

## write

Start a `worker` with the reader, the outline, the facts with their sources, and an existing page to match in tone and
structure. Read the result as that reader would, then commit.

## review

Start a `reviewer` for an **Initial review** of the range from the base commit to `HEAD`: every claim, command, path and
link against its source, and the repository's writing rules. Give it the two commit IDs and the path of the facts, not the
text of the change. Ask for a short list at the top of its report: whether the review is complete, and a line per finding
with a stable ID, `file:line` and the defect. Send the worker the accepted IDs and the path of the full report as a
correction, commit, and ask for a **Verification review** of the correction, with its two commit IDs, the accepted IDs and
the path of the worker's result. At most 2 correction rounds. Run the docs build or link check when there is one.

## deliver

Clean up the agents as `shepherd` says. Check that the worktree is clean. Write the report, naming any claim that couldn't
be checked, then finish.
