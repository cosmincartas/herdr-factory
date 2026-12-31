// The models to suggest per harness: [{ id, efforts? }]. Only suggestions: the
// field takes any name, and a list that can't be read is empty.

export type Model = { id: string; efforts?: string[] };
type CodexModel = { slug: string; visibility?: string; supported_reasoning_levels?: { effort: string }[] };
/** What loadModels asks the machine with: Herdr's functions, and fakes in the test. */
type Deps = {
  exec: (command: string, args: string[]) => Promise<{ code: number; stdout: string }>;
  home: () => string;
  readTextFile: (path: string) => Promise<string | null>;
};

// Claude Code has no command that lists models. The aliases are always its latest.
const CLAUDE = ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "fable", "opus", "sonnet", "haiku"];

export const codexModels = (json: string): Model[] => JSON.parse(json).models
  .filter((m: CodexModel) => m.visibility === "list")
  .map((m: CodexModel) => ({ id: m.slug, efforts: m.supported_reasoning_levels?.map((l) => l.effort) }));

// `pi --list-models`: a table whose first columns are provider and model.
export const piModels = (table: string) => table.split("\n").map((l) => l.trim().split(/\s+/))
  .filter((c) => c.length > 2 && c[0] !== "provider").map(([provider, model]) => ({ id: provider + "/" + model }));

export async function loadModels(harness: string, { exec, home, readTextFile }: Deps): Promise<Model[]> {
  try {
    if (harness === "claude") return CLAUDE.map((id) => ({ id }));
    if (harness === "codex") return codexModels((await readTextFile(home() + "/.codex/models_cache.json"))!);
    if (harness === "pi") {
      const r = await exec("pi", ["--list-models"]);
      return r.code ? [] : piModels(r.stdout);
    }
  } catch { /* not installed, or never started */ }
  return [];
}

export function matching(models: Model[], query: string) {
  const parts = query.toLowerCase().split(/\s+/).filter(Boolean);
  return models.filter((m) => parts.every((p) => m.id.toLowerCase().includes(p)));
}
