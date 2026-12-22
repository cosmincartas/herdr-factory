// Folds the bridge's event stream (ACP session/update payloads plus a few
// bridge events) into a list of transcript items the view draws.

import { formFields } from "./questions.js";

export class Transcript {
  constructor() {
    this.reset();
  }

  reset() {
    this.items = [];
    this.uid = 0;
    this.tools = new Map();
    this.perms = new Map();
    this.questions = new Map();
    this.session = null;
    this.mode = null;
    this.config = [];
    this.title = null;
    this.usage = null;
    this.cost = null;
    this.status = null;
    this.commands = [];
    this.plan = null;
    this.suggestion = null;
    this.exited = false;
  }

  // Adds an item (to a subagent's list, or the transcript) with an id that stays
  // the same while it is shown, however the view groups the items.
  push(item, list = this.items) {
    item.uid = ++this.uid;
    list.push(item);
    return item;
  }

  // Where an update goes: the steps of the subagent that made it, else the transcript.
  listOf(u) {
    const parent = this.tools.get(u._meta?.claudeCode?.parentToolUseId);
    return parent ? (parent.children ??= []) : this.items;
  }

  // A new message from the person: a finished plan and the suggestion are over.
  turnStarted() {
    this.suggestion = null;
    if (this.plan?.every((e) => e.status === "completed")) this.plan = null;
  }

  // Claude's last reply since the person's last message, for the footer's Copy.
  lastReply() {
    for (let i = this.items.length - 1; i >= 0 && this.items[i].kind !== "user"; i--) {
      if (this.items[i].kind === "agent" && this.items[i].text.trim()) return this.items[i].text.trim();
    }
    return "";
  }

  // A select config option by category ("model", "thought_level"), with its
  // choices flattened (ACP lets an agent group them).
  option(category) {
    const o = this.config.find((c) => c.category === category && c.type === "select");
    if (!o) return null;
    const choices = (o.options ?? []).flatMap((x) => (Array.isArray(x.options) ? x.options : [x]));
    return { ...o, choices, current: choices.find((c) => c.value === o.currentValue) ?? null };
  }

  get pendingPermission() {
    for (const p of this.perms.values()) if (p.answer === undefined) return p;
    return null;
  }

  // The oldest question still waiting for an answer (the panel above the composer).
  get pendingQuestion() {
    for (const q of this.questions.values()) if (q.answer === undefined) return q;
    return null;
  }

  apply(ev) {
    switch (ev.t) {
      case "status": this.status = ev.text; break;
      // /clear: the bridge goes on with a new session; its events follow.
      case "cleared": this.reset(); break;
      case "session":
        this.session = ev;
        this.mode = ev.modes?.currentModeId ?? this.mode;
        this.config = ev.configOptions ?? [];
        this.status = null;
        break;
      case "user": this.turnStarted(); this.push({ kind: "user", text: ev.text ?? "", images: ev.images ?? [] }); break;
      case "update": this.update(ev.update); break;
      case "usage":
        this.usage = ev.update;
        if (ev.update?.cost) this.cost = ev.update.cost;
        break;
      case "permission": {
        const item = { kind: "permission", id: ev.id, toolCall: ev.toolCall ?? {}, options: ev.options ?? [], answer: undefined };
        this.perms.set(ev.id, item);
        this.push(item);
        break;
      }
      case "permit_done": {
        const p = this.perms.get(ev.id);
        if (p) p.answer = ev.optionId;
        break;
      }
      case "question": {
        const item = { kind: "question", id: ev.id, toolCallId: ev.toolCallId ?? null, message: ev.message ?? "", fields: formFields(ev.schema), answer: undefined };
        this.questions.set(ev.id, item);
        this.push(item);
        break;
      }
      case "question_done": {
        const q = this.questions.get(ev.id);
        if (q) q.answer = { action: ev.action, content: ev.content ?? null };
        break;
      }
      case "turn_end":
        this.push({
          kind: "turn", ms: ev.ms ?? null, usage: ev.usage ?? null, reply: this.lastReply(),
          note: ev.stopReason && ev.stopReason !== "end_turn" ? stopText(ev.stopReason) : null,
        });
        break;
      case "notice": this.push({ kind: "notice", text: ev.text }); break;
      case "error": this.push({ kind: "error", text: ev.text }); break;
      case "exit":
        this.exited = true;
        this.push({ kind: "error", text: "Claude exited." });
        break;
    }
  }

  update(u) {
    switch (u?.sessionUpdate) {
      case "user_message_chunk": return this.chunk("user", u);
      case "agent_message_chunk": return this.chunk("agent", u);
      case "agent_thought_chunk": return this.chunk("thought", u);
      case "tool_call":
      case "tool_call_update": {
        let item = this.tools.get(u.toolCallId);
        if (!item) {
          item = { kind: "tool", toolCallId: u.toolCallId, title: "", status: "pending", content: [] };
          // Before the item is known, so a call can't be its own parent.
          const list = this.listOf(u);
          this.tools.set(u.toolCallId, item);
          this.push(item, list);
        }
        // ACP's tool `kind` (execute, edit, …) would clobber the item's own kind.
        for (const [k, v] of Object.entries(u)) if (v !== undefined && v !== null && k !== "sessionUpdate") item[k === "kind" ? "toolKind" : k] = v;
        return;
      }
      case "plan":
        this.plan = u.entries?.length ? u.entries : null;
        return;
      case "notice":
        this.push({ kind: "banner", severity: u.severity ?? "info", title: u.title ?? "", description: u.description ?? "" });
        return;
      case "prompt_suggestions_update":
        this.suggestion = (u.suggestions?.[0]?.prompt ?? []).filter((b) => b.type === "text").map((b) => b.text).join("").trim() || null;
        return;
      case "current_mode_update": this.mode = u.currentModeId; return;
      case "config_option_update": if (Array.isArray(u.configOptions)) this.config = u.configOptions; return;
      case "session_info_update": if (u.title) this.title = u.title; return;
      case "available_commands_update": this.commands = u.availableCommands ?? []; return;
    }
  }

  chunk(kind, u) {
    const c = u.content ?? {};
    const id = u.messageId ?? null;
    const list = this.listOf(u);
    let last = list.at(-1);
    if (!last || last.kind !== kind || (last.messageId ?? null) !== id) {
      if (kind === "user" && list === this.items) this.turnStarted();
      last = this.push({ kind, messageId: id, text: "", images: [] }, list);
    }
    if (c.type === "text") last.text += c.text ?? "";
    else if (c.type === "image" && c.path) last.images.push(c);
    else if (c.type === "resource_link") last.text += `[${c.title ?? c.name ?? c.uri}](${c.uri})`;
    else if (c.type === "resource" && c.resource?.text) last.text += `\n\`\`\`\n${c.resource.text}\n\`\`\`\n`;
  }
}

function stopText(reason) {
  return {
    cancelled: "Stopped.",
    max_tokens: "Stopped: the reply hit the token limit.",
    max_turn_requests: "Stopped: too many steps in one turn.",
    refusal: "Claude declined to continue.",
  }[reason] ?? `Stopped (${reason}).`;
}
