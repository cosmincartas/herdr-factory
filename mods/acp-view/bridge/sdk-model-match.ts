// Which row of Claude's model list an id of the settings means, and how a denied model can be spelled. Pure.
// Ported from the ACP adapter for Claude Code (Apache-2.0, Zed Industries), session-model.js; see README.md.

const HINT_SUFFIX = /-(\d+m)$/i;
const withoutHints = (value) => value.replace(/\[\d+m\]/gi, "").replace(HINT_SUFFIX, "");
const canonical = (value) => value.trim().toLowerCase().replace(HINT_SUFFIX, "[$1]");
const hintOf = (value) => canonical(value).match(/\[(\d+m)\]$/i)?.[1] ?? null;
const words = (value) => value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function normalized(value) {
  let id = withoutHints(value.trim().toLowerCase());
  const provider = id.lastIndexOf("anthropic.");
  if (provider !== -1) id = id.slice(provider + "anthropic.".length);
  return id.replace(/^anthropic\//, "").replace(/:[a-z][a-z0-9-]*$/, "").replace(/(?<=\d)\.(?=\d)/g, "-")
    .replace(/@.*$/, "").replace(/-v\d+(?::\d+)?$/, "").replace(/-fast$/, "").replace(/-\d{8}$/, "");
}

function versionOf(value) {
  const match = withoutHints(value ?? "").match(/\b(\d+)(?:[-.](\d+))?\b/);
  return match ? (match[2] ? `${match[1]}.${match[2]}` : match[1]) : null;
}

function compatible(preference, model) {
  const wanted = versionOf(preference);
  if (!wanted) return true;
  const found = versionOf(model.value) ?? versionOf(model.displayName) ?? versionOf(model.description);
  return found ? wanted === found : true;
}

/** Whether the words of `needle` are in `haystack`, adjacent and in order. */
function contains(haystack, needle) {
  const all = words(haystack), wanted = words(needle);
  return wanted.length > 0 && all.some((_, at) => wanted.every((word, i) => all[at + i] === word));
}

// The first row of the newest family version; a row of no known version ranks last.
function newest(rows) {
  let best, version = null;
  for (const row of rows) {
    const match = normalized(row.resolvedModel ?? row.value).match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?![\d.])/);
    const next = match && { major: Number(match[2]), minor: Number(match[3] ?? 0) };
    if (best === undefined || (next && (!version || next.major > version.major || (next.major === version.major && next.minor > version.minor)))) {
      [best, version] = [row, next];
    }
  }
  return best;
}

/** The row that `preference` names, or undefined: by id, by name, by the model it resolves to, then by its words. */
export function matchingModel(models, preference) {
  const wanted = preference.trim();
  if (!wanted) return undefined;
  const lower = wanted.toLowerCase();
  if (withoutHints(lower) === "best" && !models.some((m) => m.value === wanted)) return matchingModel(models, "opus");
  const id = canonical(wanted);
  const direct = models.find((m) => m.value === wanted || canonical(m.value) === id || m.displayName.toLowerCase() === lower);
  if (direct) return direct;
  const runs = (m) => m.resolvedModel != null && canonical(m.resolvedModel) === id;
  const resolved = models.find((m) => m.value !== "default" && runs(m)) ?? models.find(runs);
  if (resolved) return resolved;
  const hint = hintOf(wanted);
  // The words that name a model: no provider, date, context hint, version number, "claude", "best" or "default".
  const named = words(normalized(wanted).replace(/^(?:[^/]+\/)+(?=claude-)/, "").replace(/-latest$/, ""))
    .map((w) => (w === "opusplan" ? "opus" : w)).filter((w) => /[a-z]/.test(w) && !["claude", "best", "default"].includes(w));
  const covers = (m) => {
    const all = new Set(words(`${m.value} ${m.displayName}`));
    return named.length > 0 && named.every((w) => all.has(w));
  };
  // Without a version a family means its newest.
  const pick = versionOf(wanted) === null ? newest : (rows) => rows[0];
  const near = pick(models.filter((m) => compatible(wanted, m) && hintOf(m.value) === hint
    && (contains(m.value, wanted) || contains(m.displayName, wanted) || (contains(wanted, m.value) && covers(m)))));
  if (near) return near;
  const loose = models.filter((m) => compatible(wanted, m) && covers(m));
  return pick(loose.filter((m) => hintOf(m.value) === hint)) ?? pick(loose);
}

/** The spellings of an id to ask the SDK's matchDeniedModels about: it compares an id with the entries alone. */
export function deniedSpellings(id) {
  const last = id.slice(id.lastIndexOf("/") + 1);
  return [id, last, `version-of/${last.replace(/:.*$/, "").replace(/(?<=\d)\.(?=\d)/g, "-")}`];
}
