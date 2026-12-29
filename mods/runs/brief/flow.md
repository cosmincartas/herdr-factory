## Order, evidence and the next stages

Only the first stage's instructions are in this brief. `progress` prints those of the next stages when a report unlocks
them, each under its `##` name: follow them as part of the runbook. After a lost context, `progress instructions` prints
those of the open stages again.

It accepts a step only in the runbook's order and with its evidence; a refused one changes nothing and says what is
missing and what you can do next. Besides the commands above:

```sh
{{dir}}/progress stage <stage> done "…" --result agents/<name>/<file>   # an agent's result as evidence; repeatable
{{dir}}/check <command> [arguments]                                     # a check that counts as evidence
{{dir}}/progress question-answer 'their words'                          # what the person answered here
{{dir}}/progress instructions                                           # the open stages' instructions again
```

- `finish done` needs every stage done or skipped. Write `report.md` before you report the last stage done, and name
  each exception in it.
- A review and a check count only for the last commit, so commit first; after a new commit they are due again. `check`
  runs the command in the worktree without a shell (`check sh -c '…'` for pipes) and records how it ended. Verification
  needs one that passed. Unlike `progress` it isn't allowed ahead: the permission check judges each call. A long suite
  can run in the background; change nothing tracked until it has ended.
- A step refused for missing evidence or for going back too often can pass once on the person's word: ask with
  `finish needs-you`, and when their answer is recorded, repeat the step with `--exception <question id>`. Nothing else
  can be excepted.
- After `finish needs-you`, no stage moves until the answer is recorded. Only an answer that arrives as the message
  "Answer to question …" is recorded already. Record what the person says here, in the terminal, with `question-answer`,
  as one argument in single quotes, each apostrophe written as `'\''`, so that the shell runs nothing in it.
- A technical question that you can't settle goes to an `oracle` first, in any stage.
- At an approval gate: it is reported when its stage may start, no stage moves until its review has an answer, no
  exception gets past it, and reporting an earlier gate again takes back the stages after its own: report them again.

---

