---
name: hunt
title: Hunt for bugs
description: Agents explore the system freely from random starting points and report the bugs that reproduce. Changes no code.
match: hunt, bugs, exploratory, explore, qa, chaos
branch: chore
issue: optional
stages: prepare, map, draw, explore, confirm, report
optional: confirm
retry: draw 2
evidence: map scout + charter.md, draw sparks.md, explore tester after draw, confirm tester after explore, report report.md + clean + no-commit
---

This runbook changes nothing in the repository: no edits, no commits, no fixes.

## prepare

Read the task and the repository's instructions. Install dependencies the way the repository says, and find out how to
start the system and how to give it throwaway data (a temporary home, database, port). If it can only run against real
data or real services, ask the person. Run the repository's own checks once: what fails already is known, not a finding.

## map

Start a `scout` to list the entry points a user can reach and what the system promises (documentation, help, error
messages). From its result write `charter.md`: how to start an isolated instance, what nobody may touch, and those two
lists. It says where the walls are, not what to try: put no test ideas in it.

## draw

Give each explorer a different, random place to start, so that they don't all have the same first idea. Write 10 to 20
lines each, about this system, in `sparks/person.txt` (who uses it, and in what mood: in a hurry, distrustful, new, an
expert with a script…), `sparks/place.txt` (a part of the system) and `sparks/twist.txt` (what is unusual today: a full
disk, two windows, last year's data, a step undone halfway…). Then, in the folder of
`charter.md`, draw 3 with a new seed:

```sh
seed=$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')
awk -v seed="$seed" -v n=3 'FNR==1{f++} {v[f,++c[f]]=$0} END{srand(seed); for(i=1;i<=n;i++){s="E" i; for(k=1;k<=f;k++) s=s " | " v[k,int(rand()*c[k])+1]; print s}}' sparks/*.txt
```

Write the round, the seed and the draws in `sparks.md`, below those of earlier rounds. Don't swap a draw for one you like
better.

## explore

Start one agent per draw, at most 3, with the role file `explorer`, or `tester` in **Verification** mode if that isn't
installed. Name each `tester-<draw>` (`tester-e1`, in the second round `tester-r2-e1`), its result folder too. Give it the
path of `charter.md`, its draw, an instance of its own and the temporary settings it may use. The draw is where it starts,
not a script: tell it to follow whatever surprises it, to combine things nobody would combine, and to leave its starting
point when something else looks more promising. Don't give it your own ideas or another explorer's findings. Its limit is
40 experiments.

Ask for a log, a line per experiment: what it tried, what it expected, what happened, what that made it try next. And a
short list of suspicions, each with an ID, its steps and why a user would call it wrong. An oddity it can't explain
belongs there too.

## confirm

Drop what is known already, an environment problem or the same symptom twice. For what is left, start a fresh `tester` in
**Reproduction** mode with the steps and the observed and expected behavior. It reproduces from a clean instance and
reduces the steps. Only what reproduces is a bug; list the rest as unconfirmed, with how often it occurred. When it is
unclear whether a behavior is wrong, ask an `oracle`. An idea that is strange is no reason to drop it. Skip this stage
when nothing is left.

Go back to `draw` for another round while the last one confirmed something new, at most twice. Then tell the new
explorers in one line each which places were explored already, so that they go elsewhere.

## report

Clean up the agents as `shepherd` says, and check that no process or data of the instances is left. In `report.md`: the
confirmed bugs by severity, each with a title, shortest steps, expected and observed behavior and evidence, ready to be
filed as an issue for the `bug` runbook. Then the unconfirmed suspicions, the seeds and draws, and what nobody explored.
No bugs found is a valid result: say so, and don't pad the list. Then finish.
