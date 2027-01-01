// Claude's questions, MCP servers' forms and the "retry on another model?" dialog, as the forms the view draws, and the
// answers back.
// Rules ported from the ACP adapter for Claude Code (Apache-2.0, Zed Industries); see README.md.

import type { FormField, FormSchema } from "../../../shared/acp/contract.ts";
import type { Question, ToolInput } from "./sdk-tools.ts";

/** What `canUseTool` returns for the person's answer to a question. */
type QuestionAnswer = { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string };

export type RefusalAnswer = { behavior: "completed"; result: "retry_fallback" | "cancelled" };

/** What an MCP server takes back of its form. */
type McpContent = Record<string, string | number | boolean | string[]>;

type Form = { message: string; schema: FormSchema };

const PREVIEW = "_claude/askUserQuestionOption";
const ABORTED = "Tool use aborted";

// The questions that can be asked; a field's number is its place in this list.
const questionsOf = (input: ToolInput | undefined): Question[] => (Array.isArray(input?.questions) ? input.questions : [])
  .filter((q) => !!q && typeof q.question === "string" && Array.isArray(q.options) && q.options.length > 0);

/** The form of an AskUserQuestion input, or null when it asks nothing: then the tool is denied (NO_QUESTIONS). */
export function questionForm(input: ToolInput): Form | null {
  const questions = questionsOf(input);
  if (!questions.length) return null;
  const single = questions.length === 1;
  const properties: Record<string, FormField> = {};
  questions.forEach((q, n) => {
    const options = q.options.map((o) => ({
      const: o.label,
      title: o.label,
      ...(o.description ? { description: o.description } : {}),
      ...(o.preview ? { _meta: { [PREVIEW]: { preview: o.preview } } } : {}),
    }));
    // One question is already the form's message.
    const head = { ...(q.header ? { title: q.header } : {}), ...(single ? {} : { description: q.question }) };
    properties[`question_${n}`] = q.multiSelect ? { type: "array", ...head, items: { anyOf: options } } : { type: "string", ...head, oneOf: options };
    properties[`question_${n}_custom`] = {
      type: "string",
      title: "Other",
      description: q.multiSelect
        ? "Type your own answer to add to your selection above (optional)."
        : "Type your own answer, or add a note to the option you chose above (optional).",
    };
  });
  return { message: single ? questions[0].question : "Please answer the following questions.", schema: { type: "object", properties } };
}

export const NO_QUESTIONS: Readonly<Extract<QuestionAnswer, { behavior: "deny" }>> = Object.freeze({ behavior: "deny", message: "AskUserQuestion called with no valid questions." });

const record = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});

/**
 * What `canUseTool` returns for the person's answer. Only an accept or a decline (Skip) lets the tool go on, which then
 * reads the answers; anything else throws.
 * `reportUnanswered`: Claude listed that it takes the mark on questions left open.
 */
export function questionResult(input: ToolInput, action: string, content: unknown, { reportUnanswered = false }: { reportUnanswered?: boolean } = {}): QuestionAnswer {
  if (action !== "accept" && action !== "decline") throw new Error(ABORTED);
  const questions = questionsOf(input);
  if (!questions.length) return { ...NO_QUESTIONS };
  const answers: Record<string, string> = {};
  const annotations: Record<string, { notes?: string; unanswered?: string }> = {};
  const fields = action === "accept" ? record(content) : {};
  if (action === "accept") questions.forEach((q, n) => {
    const own = fields[`question_${n}_custom`];
    const custom = typeof own === "string" ? own.trim() : "";
    const value = fields[`question_${n}`];
    const picks = (Array.isArray(value) ? value : [value]).filter((v) => ["string", "number", "boolean"].includes(typeof v)).map(String).filter(Boolean);
    if (q.multiSelect) {
      // Claude splits on ", ", so an item that holds it, or a quote, is quoted.
      const all = (custom ? [...picks, custom] : picks).map((i) => (i.includes(", ") || i.includes('"') ? JSON.stringify(i) : i)).join(", ");
      if (all) answers[q.question] = all;
      return;
    }
    const picked = picks.join(", ");
    if (picked) {
      answers[q.question] = picked;
      if (custom) annotations[q.question] = { notes: custom };
    } else if (custom) answers[q.question] = custom;
  });
  if (reportUnanswered) for (const q of questions) {
    if (answers[q.question] === undefined) annotations[q.question] = { unanswered: action === "decline" ? "dismissed" : "skipped" };
  }
  return { behavior: "allow", updatedInput: { ...input, answers, ...(Object.keys(annotations).length ? { annotations } : {}) } };
}

/** The form of an MCP server's request, or null for a URL one, which is cancelled unseen. */
export function mcpForm(request: { mode?: string; message: string; requestedSchema?: unknown }): Form | null {
  if (request?.mode === "url") return null;
  const schema = record(request?.requestedSchema);
  return { message: request.message, schema: { ...schema, type: "object", properties: schema.properties as FormSchema["properties"] ?? {} } };
}

export function mcpResult(action: "accept" | "decline" | "cancel", content: unknown): { action: "accept" | "decline" | "cancel"; content?: McpContent } {
  if (action === "accept") return { action, content: record(content) as McpContent };
  return { action: action === "decline" ? "decline" : "cancel" };
}

/** The form of a `refusal_fallback_prompt` dialog, or null for any other or unreadable one: answer `{ behavior: "cancelled" }`. */
export function refusalForm(dialog: { dialogKind: string; payload?: unknown }): Form | null {
  if (dialog?.dialogKind !== "refusal_fallback_prompt") return null;
  const { originalModel, fallbackModel, apiRefusalCategory, guidanceText } = record(dialog.payload);
  if (typeof originalModel !== "string" || typeof fallbackModel !== "string") return null;
  const category = typeof apiRefusalCategory === "string" && apiRefusalCategory ? ` (${apiRefusalCategory})` : "";
  const guidance = typeof guidanceText === "string" && guidanceText ? `\n\n${guidanceText}` : "";
  return {
    message: `${originalModel} declined this request${category}. Retry with ${fallbackModel}?${guidance}`,
    schema: {
      type: "object",
      properties: {
        choice: {
          type: "string",
          oneOf: [
            { const: "retry_fallback", title: `Retry with ${fallbackModel}`, description: `The session continues on ${fallbackModel}.` },
            { const: "cancelled", title: "Keep the refusal", description: "You can send a new message." },
          ],
        },
      },
    },
  };
}

// Only a chosen retry switches the model.
export function refusalResult(action: string, content: unknown): RefusalAnswer {
  return { behavior: "completed", result: action === "accept" && record(content).choice === "retry_fallback" ? "retry_fallback" : "cancelled" };
}
