// The models to suggest per harness: [{ id, efforts? }]. Only suggestions: the
// field takes any name, and a list that can't be read is empty.

// Claude Code has no command that lists models. The aliases are always its latest.
const CLAUDE = ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "fable", "opus", "sonnet", "haiku"];

export const codexModels = (json) => JSON.parse(json).models
  .filter((m) => m.visibility === "list")
  .map((m) => ({ id: m.slug, efforts: m.supported_reasoning_levels?.map((l) => l.effort) }));

// `pi --list-models`: a table whose first columns are provider and model.
export const piModels = (table) => table.split("\n").map((l) => l.trim().split(/\s+/))
  .filter((c) => c.length > 2 && c[0] !== "provider").map(([provider, model]) => ({ id: provider + "/" + model }));

export async function loadModels(harness, { exec, home, readTextFile }) {
  try {
    if (harness === "claude") return CLAUDE.map((id) => ({ id }));
    if (harness === "codex") return codexModels(await readTextFile(home() + "/.codex/models_cache.json"));
    if (harness === "pi") {
      const r = await exec("pi", ["--list-models"]);
      return r.code ? [] : piModels(r.stdout);
    }
  } catch { /* not installed, or never started */ }
  return [];
}

export function matching(models, query) {
  const parts = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => parts.every((p) => m.id.toLowerCase().includes(p)));
}
