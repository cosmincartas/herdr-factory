// What a tool asks the person, and what each answer means. `decide` is the only place that lets a tool run, and only
// for an allow option that this very request offered; anything else is a deny or throws.
// Rules ported from the ACP adapter for Claude Code (Apache-2.0, Zed Industries); see README.md.

import type { PermissionOption } from "../../../shared/acp/contract.ts";
import type { AgentToolCall, AgentToolContent } from "./agent.ts";
import type { Mode } from "./sdk-options.ts";
import type { ToolInput } from "./sdk-tools.ts";

type Rule = { toolName: string; ruleContent?: string };
type Destination = "userSettings" | "projectSettings" | "localSettings" | "session" | "cliArg";
type RulesUpdate = { type: "addRules" | "replaceRules" | "removeRules"; rules: Rule[]; behavior: "allow" | "deny" | "ask"; destination: Destination };
/** A change of the permissions, as Claude Code suggests it and takes it back. */
type Update =
  | RulesUpdate
  | { type: "setMode"; mode: Mode; destination: Destination }
  | { type: "addDirectories" | "removeDirectories"; directories: string[]; destination: Destination };

/** What `canUseTool` got besides the tool and its input. */
type Asked = {
  toolUseID: string;
  suggestions?: unknown;
  matchedAskRule?: unknown;
  suppressAlwaysAllowRule?: boolean;
  displayName?: string;
  defaultToNo?: boolean;
  blockedPath?: string;
};

type AskedCard = { title: string; kind: string; content?: AgentToolContent[]; locations?: { path: string }[] };

/** A mode of the session, or just its id. */
type ModeRef = (string & { id?: undefined }) | { id: string };

/** `card.content` is the preview when there is one. `availableModes`: the session's; a bare id does too. */
type AskContext = { cwd: string; home?: string; card: AskedCard; availableModes?: ModeRef[]; prePlanMode?: string };

type Offer = {
  updates: Update[] | undefined;
  persistent: boolean;
  displayName: string | undefined;
  cwd: string;
  home: string | undefined;
  availableModes: ModeRef[] | undefined;
  prePlanMode: string | undefined;
};

/** What `canUseTool` returns. */
type Decision =
  | {
    behavior: "allow";
    updatedInput: ToolInput;
    updatedPermissions?: Update[];
    toolUseID: string;
    decisionClassification: "user_permanent" | "user_temporary";
  }
  | { behavior: "deny"; message: string; interrupt?: boolean; toolUseID: string; decisionClassification: "user_reject" };

const MODES: unknown[] = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"];
const DESTINATIONS: unknown[] = ["session", "cliArg", "userSettings", "projectSettings", "localSettings"];
const EXIT_PLAN_MODES: Record<string, Mode> = { "exit-plan-auto": "auto", "exit-plan-bypass": "bypassPermissions", "exit-plan-accept-edits": "acceptEdits", "exit-plan-default": "default" };
const RANK: Record<string, number> = { allow_once: 0, allow_always: 1, reject_once: 3 };
const MAX_PREVIEW_BYTES = 1024 * 1024;

const option = (optionId: string, name: string, kind: string): PermissionOption => ({ optionId, name, kind });
const once = (name = "Yes") => option("allow-once", name, "allow_once");
const always = (name: string) => option("allow-with-updates", name, "allow_always");
const reject = (name = "No") => option("reject", name, "reject_once");
const plain = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

// --- the suggested rules -------------------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const safe = (v: unknown, max: number) => typeof v === "string" && v.length <= max && v.trim() !== "" && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v.trim());
const isRule = (r: unknown): r is Rule => isRecord(r) && safe(r.toolName, 512) && (r.ruleContent === undefined || safe(r.ruleContent, 10_000));

function isUpdate(u: unknown): u is Update {
  if (!isRecord(u) || !DESTINATIONS.includes(u.destination)) return false;
  switch (u.type) {
    case "addRules": case "replaceRules": case "removeRules":
      return Array.isArray(u.rules) && u.rules.length <= 100 && (u.type === "replaceRules" || u.rules.length > 0)
        && u.rules.every(isRule) && (["allow", "deny", "ask"] as unknown[]).includes(u.behavior);
    case "setMode": return MODES.includes(u.mode);
    case "addDirectories": case "removeDirectories":
      return Array.isArray(u.directories) && u.directories.length > 0 && u.directories.length <= 100 && u.directories.every((d) => safe(d, 4096));
    default: return false;
  }
}

// A copy of Claude's suggestions, so what the person approved is what goes back; undefined when any part is not valid.
function changeSet(suggestions: unknown): Update[] | undefined {
  try {
    if (!Array.isArray(suggestions) || suggestions.length === 0 || suggestions.length > 100 || !suggestions.every(isUpdate)) return undefined;
    return structuredClone(suggestions);
  } catch {
    return undefined;
  }
}

const localRule = (toolName: string, ruleContent?: string): Update[] => [{ type: "addRules", rules: [{ toolName, ...(ruleContent === undefined ? {} : { ruleContent }) }], behavior: "allow", destination: "localSettings" }];

// --- paths (POSIX; the pure files import nothing of Node) ----------------------------------------------------------

function normalize(p: string) {
  const absolute = p.startsWith("/");
  const out: string[] = [];
  for (const part of p.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length && out.at(-1) !== "..") out.pop();
    else if (part !== ".." || !absolute) out.push(part);
  }
  const joined = (absolute ? "/" : "") + out.join("/");
  if (!joined) return ".";
  return p.endsWith("/") && out.length ? joined + "/" : joined;
}
const resolve = (cwd: string, p: string) => normalize(p.startsWith("/") ? p : cwd + "/" + p).replace(/(.)\/$/, "$1");
const isInside = (dir: string, path: string) => path === dir || path.startsWith(dir.endsWith("/") ? dir : dir + "/");
const basename = (p: string) => p.replace(/\/+$/, "").split("/").at(-1);
const dirname = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";

// --- labels of Bash and PowerShell ---------------------------------------------------------------------------------

function displayList(values: string[]) {
  if (values.join(", ").length > 50) return "similar";
  if (values.length < 3) return values.join(" and ");
  return `${values.slice(0, -1).join(", ")}, and ${values.at(-1)}`;
}

// The shortest endings that tell the paths apart.
function displayPaths(paths: string[]) {
  const all = [...new Set(paths.map(normalize))];
  const parts = all.map((p) => p.split("/").filter(Boolean));
  const suffix = (i: number, depth: number) => parts[i].slice(-depth).join("/") || all[i];
  const names = all.map((path, i) => {
    let name = basename(path) || path;
    for (let depth = 1; depth <= parts[i].length; depth++) {
      const candidate = suffix(i, depth);
      if (all.every((_, o) => o === i || suffix(o, depth) !== candidate)) { name = candidate; break; }
      if (depth === parts[i].length) name = path;
    }
    return name.endsWith("/") ? name : name + "/";
  });
  return names.length <= 2 ? displayList(names) : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

function shellLabel(toolName: string, updates: Update[]) {
  const representable = updates.every((u) => u.type === "addDirectories" ? u.destination === "session"
    : u.type === "addRules" && u.behavior === "allow" && u.rules.every((r) => (r.toolName === toolName || r.toolName === "Read") && plain(r.ruleContent)));
  if (!representable) return undefined;
  const rules = updates.flatMap((u) => (u.type === "addRules" ? u.rules : []));
  const reads = rules.filter((r) => r.toolName === "Read").map((r) => r.ruleContent!.replace(/\/\*\*$/, "")).filter(Boolean);
  const commands = [...new Set(rules.filter((r) => r.toolName === toolName).map((r) => r.ruleContent!.replace(/:\*$/, "")))];
  const directories = updates.flatMap((u) => (u.type === "addDirectories" ? u.directories : []));
  const paths = [...directories, ...reads];
  if (commands.length === 0) {
    if (!paths.length) return undefined;
    if (!directories.length) return `Yes, allow reading from ${displayPaths(reads)} from this project`;
    return `Yes, and always allow access to ${displayPaths(paths)} from this project`;
  }
  if (!paths.length) return `Yes, and don't ask again for ${displayList(commands)} commands`;
  return paths.length === 1 && commands.length === 1
    ? `Yes, and allow access to ${displayPaths(paths)} and ${displayList(commands)} commands`
    : `Yes, and allow ${displayPaths(paths)} access and ${displayList(commands)} commands`;
}

// --- labels of the file tools --------------------------------------------------------------------------------------

// The "during this session" label, only when the suggestions are for this session and cover the file.
function fileLabel(updates: Update[], filePath: string | undefined, operation: "read" | "write", cwd: string, home: string | undefined) {
  const tool = operation === "read" ? "Read" : "Edit";
  const allows = (u: Update): u is RulesUpdate => u.type === "addRules" && u.behavior === "allow";
  const forSession = updates.every((u) => u.destination === "session" && (
    u.type === "setMode" ? operation === "write" && u.mode === "acceptEdits"
      : u.type === "addDirectories" ? operation === "write"
        : allows(u) && u.rules.every((r) => r.toolName === tool)));
  if (!forSession) return undefined;
  const path = filePath && resolve(cwd, filePath);
  const inClaude = operation === "write" && !!path && (isInside(resolve(cwd, ".claude"), path) || (!!home && isInside(resolve(home, ".claude"), path)));
  const broad = updates.some((u) => allows(u) && u.rules.some((r) => r.toolName === tool && r.ruleContent === undefined));
  const acceptEdits = operation === "write" && updates.some((u) => u.type === "setMode");
  if (path) {
    const covered = updates.flatMap((u) => u.type === "addDirectories" ? u.directories
      : allows(u) ? u.rules.map((r) => plain(r.ruleContent)?.replace(/[/\\]\*\*$/, "")).filter((v) => v !== undefined) : [])
      .some((c) => { const at = resolve(cwd, c); return at === dirname(path) || isInside(at, path); });
    if (!covered && !broad && !(acceptEdits && !inClaude)) return undefined;
  } else if (!broad && !acceptEdits) return undefined;
  if (inClaude && updates.some((u) => u.type === "addRules" && u.rules.some((r) => r.toolName === "Edit"))) {
    return "Yes, and allow Claude to edit its own settings for this session";
  }
  if (!path || isInside(resolve(cwd, "."), path)) return operation === "read" ? "Yes, during this session" : "Yes, allow all edits during this session";
  const directory = basename(dirname(path)) || "this directory";
  return operation === "read"
    ? `Yes, allow reading from ${directory}/ during this session`
    : `Yes, allow all edits in ${directory}/ during this session`;
}

const FILE_TOOLS: Record<string, [operation: "read" | "write", key: "file_path" | "path" | "notebook_path", orCwd?: boolean]> = {
  Read: ["read", "file_path"], Glob: ["read", "path", true], Grep: ["read", "path", true],
  Edit: ["write", "file_path"], Write: ["write", "file_path"], NotebookEdit: ["write", "notebook_path"],
};

// --- the options ---------------------------------------------------------------------------------------------------

const isMcpAllow = (updates: Update[] | undefined, name: string) => !!updates && updates.every((u) => u.type === "addRules" && u.behavior === "allow"
  && u.rules.length > 0 && u.rules.every((r) => r.toolName === name && r.ruleContent === undefined));

// `updates` are the suggestions that may be made permanent; `persistent` says whether a rule of our own may be.
function optionsFor(name: string, input: ToolInput, { updates, persistent, displayName, cwd, home, availableModes, prePlanMode }: Offer): PermissionOption[] {
  const withUpdate = (label: string | undefined) => [once(), ...(updates && label ? [always(label)] : []), reject()];
  const label = plain(displayName) ?? name;
  if (name.startsWith("mcp__computer-use__")) {
    return withUpdate(persistent && isMcpAllow(updates, name) ? `Yes, and don't ask again for ${label}` : undefined);
  }
  if (Object.hasOwn(FILE_TOOLS, name)) {
    const [operation, key, orCwd] = FILE_TOOLS[name];
    return withUpdate(updates && fileLabel(updates, plain(input[key]) ?? (orCwd ? cwd : undefined), operation, cwd, home));
  }
  switch (name) {
    case "Bash": case "PowerShell": return withUpdate(updates && shellLabel(name, updates));
    case "WebFetch": {
      let host;
      // Without a URL this throws, as for one that is none.
      try { host = new (URL as new (url: string | undefined) => URL)(plain(input.url)).hostname; } catch {}
      return host && persistent ? [once(), always(`Yes, and don't ask again for ${host}`), reject()] : [once(), reject()];
    }
    case "Skill": {
      const skill = plain(input.skill);
      const out = [once()];
      if (skill && persistent) {
        out.push(option("allow-skill-exact", `Yes, and don't ask again for ${skill}`, "allow_always"));
        const space = skill.indexOf(" ");
        if (space > 0) out.push(option("allow-skill-prefix", `Yes, and don't ask again for ${skill.slice(0, space)}:* commands`, "allow_always"));
      }
      return [...out, reject()];
    }
    case "EnterPlanMode": return [once("Yes, enter plan mode"), reject("No, start implementing now")];
    case "ExitPlanMode": {
      const offered = new Set((availableModes ?? []).map((m) => m.id ?? m));
      const elevated = (prePlanMode === "bypassPermissions" ? ["bypassPermissions", "auto"] : ["auto", "bypassPermissions"]).filter((m) => offered.has(m));
      return [
        ...elevated.map((m) => m === "auto"
          ? option("exit-plan-auto", "Yes, and use auto mode", "allow_always")
          : option("exit-plan-bypass", "Yes, and bypass permissions", "allow_always")),
        ...(elevated.length ? [] : [option("exit-plan-accept-edits", "Yes, auto-accept edits", "allow_always")]),
        option("exit-plan-default", "Yes, manually approve edits", "allow_once"),
        reject("No, keep planning"),
      ];
    }
    case "SandboxNetworkAccess": {
      const host = plain(input.host);
      const u = updates?.length === 1 ? updates[0] : undefined;
      const exact = !!host && u?.type === "addRules" && u.behavior === "allow" && u.destination === "localSettings" && u.rules.length === 1
        && u.rules[0].toolName === name && plain(u.rules[0].ruleContent) === host;
      return withUpdate(exact ? `Yes, and don't ask again for ${host}` : undefined);
    }
  }
  if (name.startsWith("mcp__")) {
    return withUpdate(persistent && isMcpAllow(updates, name) ? `Yes, and don't ask again for ${label} commands` : undefined);
  }
  return persistent ? [once(), always(`Yes, and don't ask again for ${label} commands`), reject()] : [once(), reject()];
}

// The rules an offered "allow … always" option writes.
function updatesFor(name: string, input: ToolInput, optionId: string, updates: Update[] | undefined): Update[] {
  if (name === "Skill" && optionId.startsWith("allow-skill-")) {
    const skill = plain(input.skill);
    if (!skill || skill.length > 1_000) throw new Error("Invalid Skill permission input");
    if (optionId === "allow-skill-exact") return localRule("Skill", skill);
    const space = skill.indexOf(" ");
    if (space <= 0) throw new Error("Skill prefix permission requires arguments");
    return localRule("Skill", `${skill.slice(0, space)}:*`);
  }
  if (name === "WebFetch") {
    const host = new URL(input.url!).hostname;
    if (!host) throw new Error("Invalid WebFetch permission input");
    return localRule("WebFetch", `domain:${host}`);
  }
  // These write what Claude suggested; a tool not listed here gets a rule for itself.
  const suggested = Object.hasOwn(FILE_TOOLS, name) || ["Bash", "PowerShell", "SandboxNetworkAccess", "EnterPlanMode", "ExitPlanMode"].includes(name) || name.startsWith("mcp__");
  if (!suggested) return localRule(name);
  if (!updates) throw new Error("Invalid durable permission selection");
  return structuredClone(updates);
}

// --- the request ---------------------------------------------------------------------------------------------------

const text = (value: unknown, max: number) => {
  if (typeof value !== "string") return undefined;
  const s = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").replace(/\s+/g, " ").trim();
  return s && s.length <= max ? s : undefined;
};

// The card as the request shows it again.
function requestCall(name: string, input: ToolInput, asked: Asked, card: AskedCard): AgentToolCall {
  const host = name === "SandboxNetworkAccess" ? text(input.host, 160) : undefined;
  const computer = name.startsWith("mcp__computer-use__");
  const subject = host ?? (computer ? text(asked.displayName, 160) : undefined);
  const blocked = text(asked.blockedPath, 4096);
  const extra = blocked && !card.locations?.some((l) => l.path === blocked) ? [{ path: blocked }] : [];
  let content: AgentToolContent[] = card.content ?? [];
  if (!content.length && (host || computer)) {
    content = [{ type: "content", content: { type: "text", text: `\`\`\`json\n${JSON.stringify(input, null, 2)}\n\`\`\`` } }];
  }
  return {
    toolCallId: asked.toolUseID,
    name,
    status: "pending",
    rawInput: structuredClone(input),
    title: subject ?? card.title,
    kind: card.kind,
    content,
    ...(card.locations !== undefined || extra.length ? { locations: [...(card.locations ?? []), ...extra] } : {}),
  };
}

/**
 * A request of `canUseTool` (not AskUserQuestion, which is a form). `name`: the tool.
 * `decide`'s `auto`: what a plan approved with auto mode gets, when the model has none.
 */
export function permissionRequest(name: string, input: ToolInput, asked: Asked, ctx: AskContext) {
  if (name === "AskUserQuestion") throw new Error("AskUserQuestion is a question, not a permission");
  // The person's own ask rule, or a rule that would grant more than this one request: no "always".
  const persistent = asked.matchedAskRule === undefined && asked.suppressAlwaysAllowRule !== true;
  const updates = persistent ? changeSet(asked.suggestions) : undefined;
  const options = optionsFor(name, input, {
    updates, persistent, displayName: asked.displayName, cwd: ctx.cwd, home: ctx.home ?? process.env.HOME,
    availableModes: ctx.availableModes, prePlanMode: ctx.prePlanMode,
  });
  // Claude's hint to open on "No": the view has only the order.
  const rank = (o: PermissionOption) => (asked.defaultToNo === true && o.kind === "reject_once" ? -1 : RANK[o.kind!]);
  options.sort((a, b) => rank(a) - rank(b));
  // Our own list: what the caller does with `options` cannot widen what `decide` takes.
  const offered = new Set(options.map((o) => o.optionId));
  const toolUseID = asked.toolUseID;

  // `autoSupported`: of the model in use when the person answers, which need not be the one at the request.
  // `auto`: the mode that stands for auto with the model in use when the person answers, which need not be the one at
  // the request.
  function decide(optionId: string, { auto = "auto" }: { auto?: Mode } = {}): Decision {
    if (!offered.has(optionId)) throw new Error(`Permission option was not offered: ${optionId}`);
    const allow = (updatedPermissions: Update[] | undefined, permanent: boolean): Decision => ({
      behavior: "allow",
      updatedInput: input,
      ...(updatedPermissions ? { updatedPermissions } : {}),
      toolUseID,
      decisionClassification: permanent ? "user_permanent" : "user_temporary",
    });
    const deny = (message: string, interrupt?: boolean): Decision => ({ behavior: "deny", message, ...(interrupt ? { interrupt: true } : {}), toolUseID, decisionClassification: "user_reject" });
    if (optionId === "reject") {
      // "Keep planning" stops the turn; any other "No" lets Claude go on.
      return name === "ExitPlanMode" ? deny("User chose to keep planning", true) : deny("User refused permission to run tool");
    }
    if (name === "ExitPlanMode") {
      let mode = EXIT_PLAN_MODES[optionId];
      if (!mode) throw new Error(`Unknown permission option: ${optionId}`);
      if (mode === "auto") mode = auto;
      return allow([{ type: "setMode", mode, destination: "session" }], mode !== "default");
    }
    if (optionId === "allow-once") return allow(undefined, false);
    return allow(updatesFor(name, input, optionId, updates), true);
  }

  return { toolCall: requestCall(name, input, asked, ctx.card), options, decide };
}

/**
 * The diff a Write's approval shows: its only look at what gets overwritten. Undefined when there is none to show (no
 * path, or a file that is too large, binary or unreadable).
 * `readFile`: rejects with code ENOENT for a missing file. It must also reject what is not a regular file: a FIFO would
 * block.
 */
export async function writePreview(input: ToolInput | undefined, cwd: string, readFile: (path: string) => Promise<Uint8Array | string>): Promise<AgentToolContent[] | undefined> {
  const path = [input?.file_path, input?.path].find((v) => typeof v === "string");
  const content = [input?.content, input?.file_text, input?.file_content].find((v) => typeof v === "string");
  if (path === undefined || content === undefined) return undefined;
  let oldText: string | null;
  try {
    const bytes = await readFile(path.startsWith("/") ? path : resolve(cwd, path));
    const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
    if (data.length > MAX_PREVIEW_BYTES || data.subarray(0, 8000).includes(0)) return undefined;
    // CRLF shows as LF, as in Claude Code's own approval.
    oldText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data).replaceAll("\r\n", "\n");
  } catch (e) {
    if ((e as { code?: string } | undefined)?.code !== "ENOENT") return undefined;
    oldText = null;
  }
  return [{ type: "diff", path, oldText, newText: content }];
}
