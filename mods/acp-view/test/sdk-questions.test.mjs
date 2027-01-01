// The forms of the adapter's elicitation.js, and the answers back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_QUESTIONS, mcpForm, mcpResult, questionForm, questionResult, refusalForm, refusalResult } from "../bridge/sdk-questions.ts";
import { formFields } from "../logic/questions.ts";

const one = { question: "Which store?", header: "Store", multiSelect: false, options: [{ label: "SQLite", description: "A file" }, { label: "Postgres", preview: "pg" }] };
const many = { question: "Which checks?", header: "Checks", multiSelect: true, options: [{ label: "lint" }, { label: "types" }] };
const input = { questions: [one, many] };
const custom = { multi: "Type your own answer to add to your selection above (optional).", single: "Type your own answer, or add a note to the option you chose above (optional)." };

test("one question is the form's message; its options keep description and preview", () => {
  assert.deepEqual(questionForm({ questions: [one] }), {
    message: "Which store?",
    schema: {
      type: "object",
      properties: {
        question_0: {
          type: "string", title: "Store",
          oneOf: [
            { const: "SQLite", title: "SQLite", description: "A file" },
            { const: "Postgres", title: "Postgres", _meta: { "_claude/askUserQuestionOption": { preview: "pg" } } },
          ],
        },
        question_0_custom: { type: "string", title: "Other", description: custom.single },
      },
    },
  });
});

test("several questions, one multi-select: each field has its question; nothing is required", () => {
  const form = questionForm(input);
  assert.equal(form.message, "Please answer the following questions.");
  assert.deepEqual(Object.keys(form.schema.properties), ["question_0", "question_0_custom", "question_1", "question_1_custom"]);
  assert.equal(form.schema.properties.question_0.description, "Which store?");
  assert.deepEqual(form.schema.properties.question_1, { type: "array", title: "Checks", description: "Which checks?", items: { anyOf: [{ const: "lint", title: "lint" }, { const: "types", title: "types" }] } });
  assert.equal(form.schema.properties.question_1_custom.description, custom.multi);
  assert.equal(form.schema.required, undefined);
  assert.deepEqual(formFields(form.schema).map((f) => [f.key, f.kind, f.other?.key]), [["question_0", "single", "question_0_custom"], ["question_1", "multi", "question_1_custom"]]);
});

test("an input that asks nothing has no form and is denied", () => {
  for (const bad of [{}, { questions: [] }, { questions: [{ question: "q", options: [] }] }, { questions: "q" }]) {
    assert.equal(questionForm(bad), null);
    assert.equal(questionResult(bad, "accept", {}).behavior, "deny");
  }
  assert.equal(NO_QUESTIONS.behavior, "deny");
});

const answered = (content, options) => questionResult(input, "accept", content, options).updatedInput;

test("accept: the pick, the multi-select joined, keyed by the question", () => {
  assert.deepEqual(questionResult(input, "accept", { question_0: "SQLite", question_1: ["lint", "types"] }), {
    behavior: "allow", updatedInput: { ...input, answers: { "Which store?": "SQLite", "Which checks?": "lint, types" } },
  });
});

test("accept: free text alone is the answer; beside a single pick a note; in a multi-select one more item", () => {
  assert.deepEqual(answered({ question_0_custom: " DuckDB ", question_1_custom: "e2e" }).answers, { "Which store?": "DuckDB", "Which checks?": "e2e" });
  const both = answered({ question_0: "SQLite", question_0_custom: "in memory", question_1: ["lint"], question_1_custom: "slow, too" });
  assert.deepEqual(both.answers, { "Which store?": "SQLite", "Which checks?": 'lint, "slow, too"' });
  assert.deepEqual(both.annotations, { "Which store?": { notes: "in memory" } });
});

test("accept: values that are no answer are dropped, and open questions are marked only when Claude takes it", () => {
  assert.deepEqual(answered({ question_0: { x: 1 } }), { ...input, answers: {} });
  assert.deepEqual(answered(null), { ...input, answers: {} });
  assert.deepEqual(answered({ question_0: "SQLite" }, { reportUnanswered: true }).annotations, { "Which checks?": { unanswered: "skipped" } });
});

test("decline (Skip) goes on with no answers", () => {
  assert.deepEqual(questionResult(input, "decline", { question_0: "SQLite" }), { behavior: "allow", updatedInput: { ...input, answers: {} } });
  assert.deepEqual(questionResult(input, "decline", undefined, { reportUnanswered: true }).updatedInput.annotations,
    { "Which store?": { unanswered: "dismissed" }, "Which checks?": { unanswered: "dismissed" } });
});

test("cancel, and anything unknown, aborts the tool", () => {
  for (const action of ["cancel", undefined, "allow", ""]) assert.throws(() => questionResult(input, action, { question_0: "SQLite" }), /Tool use aborted/);
});

test("an MCP server's form, and its answers", () => {
  assert.deepEqual(mcpForm({ serverName: "s", message: "Name?", requestedSchema: { type: "object", properties: { n: { type: "string" } }, required: ["n"] } }),
    { message: "Name?", schema: { type: "object", properties: { n: { type: "string" } }, required: ["n"] } });
  assert.deepEqual(mcpForm({ message: "OK?" }), { message: "OK?", schema: { type: "object", properties: {} } });
  assert.equal(mcpForm({ mode: "url", url: "https://a.example", message: "Sign in" }), null);
  assert.deepEqual(mcpResult("accept", { n: "x" }), { action: "accept", content: { n: "x" } });
  for (const bad of [undefined, null, "x", [1]]) assert.deepEqual(mcpResult("accept", bad), { action: "accept", content: {} });
  assert.deepEqual(mcpResult("decline", { n: "x" }), { action: "decline" });
  for (const action of ["cancel", undefined, "other"]) assert.deepEqual(mcpResult(action), { action: "cancel" });
});

test("the refusal dialog: only a chosen retry switches the model", () => {
  const dialog = { dialogKind: "refusal_fallback_prompt", payload: { originalModel: "A", fallbackModel: "B", apiRefusalCategory: "cyber", guidanceText: "More." } };
  const form = refusalForm(dialog);
  assert.equal(form.message, "A declined this request (cyber). Retry with B?\n\nMore.");
  assert.deepEqual(form.schema.properties.choice.oneOf.map((o) => [o.const, o.title]), [["retry_fallback", "Retry with B"], ["cancelled", "Keep the refusal"]]);
  assert.equal(refusalForm({ dialogKind: "other", payload: dialog.payload }), null);
  assert.equal(refusalForm({ dialogKind: "refusal_fallback_prompt", payload: { originalModel: "A" } }), null);
  assert.deepEqual(refusalResult("accept", { choice: "retry_fallback" }), { behavior: "completed", result: "retry_fallback" });
  for (const [action, content] of [["accept", { choice: "cancelled" }], ["accept", {}], ["decline", { choice: "retry_fallback" }], ["cancel", undefined]]) {
    assert.deepEqual(refusalResult(action, content), { behavior: "completed", result: "cancelled" });
  }
});
