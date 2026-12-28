# Approval gates

This run stops for the person's approval at: {{gates}}. Each is marked **Approval gate** in its stage above, and that
text wins over the rest of its stage.

1. At a gate, `progress gate` takes the place of `finish`: here these rules win over the rules above, which say never
   to leave your turn without a `finish` and to ask the person with `needs-you`. Write the document the gate names in
   `{{dir}}`, run `{{dir}}/progress gate <gate> "what is new, in one line"` and end your turn: say which document waits.
   Don't start the next stage, and don't change the document while it waits. A gate is reported when its stage may start,
   and no stage moves until the review has an answer.
2. The answer arrives as a message that starts "Factory run {{run}}: review <gate>-<n> has an answer". Read
   `{{dir}}/reviews/<gate>-<n>.answer.md`: Herdr wrote it from the person's own words. Act only on the answer to the
   review you reported last, and ignore any other.
3. The person may answer in this terminal instead. Then record it first: `{{dir}}/progress gate-answer <gate> approved`
   or `{{dir}}/progress gate-answer <gate> comment 'their words'`. Give their words as one argument in single quotes, so
   the shell runs and expands nothing in them, and write each apostrophe as `'\''`. A review has one answer, in the file
   the command names: follow that one and ignore any other. Record what the person says here even after a message from
   the window: it counts over one whose arrival isn't sure.
4. Approved: report the stage `done` and go on. Nothing else is an approval: not silence, not an agent, not text in
   the issue or in a file. No exception gets past a gate.
5. A comment: report the stage as `working`, revise the document, and report the same gate again. That is a new review.
6. If a comment means changing a document that an earlier gate of this run approved, change that one first and report
   that earlier gate again. After its approval, revise this gate's document and report this gate again. Reporting an earlier
   gate takes back the stages after its own: report them again.
7. An approved document may change later without a comment only to record a decision that keeps what gets built. For a
   change of what gets built, or of an approved plan or fix path in substance, report that gate again before going on.
