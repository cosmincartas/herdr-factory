// Markdown preview: opens a .md file in an md-preview pane (mods/md-preview), one per tab.
// A tab that already has one switches it to the file through the shared "md-preview.show"
// ({ [tab]: { file, on, at } }); otherwise a new pane splits off to the right.
import { focused, panes, run, shared, setShared } from "herdr";

export const PREVIEW_MOD = "md-preview";
const SHOW = "md-preview.show";

/** A file the preview can show. */
export const isMarkdown = (name: string): boolean => /\.(md|markdown|mdx)$/i.test(name);

/** Shows `file` (on machine `on`, null here) in this tab's preview. `beside`: the pane a new
 *  preview splits from (else the focused one). */
export function previewMarkdown(file: string, on: string | null, { beside }: { beside?: string | null } = {}): void {
  const tab = focused()?.tab ?? null;
  const live = panes();
  if (tab) {
    const tabs = new Set(live.map(p => p.tab)), req: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(shared(SHOW) ?? {})) if (tabs.has(k)) req[k] = v;  // closed tabs drop out
    req[tab] = { file, on: on ?? null, at: Date.now() };
    setShared(SHOW, req);
    const open = live.find(p => p.tab === tab && p.mod === PREVIEW_MOD);
    if (open) return;  // it follows SHOW; the keyboard stays where it is
  }
  const props = { tab, file, on: on ?? null };
  const from = beside && live.some(p => p.pane === beside) ? beside : null;
  try { run("pane.split", { direction: "right", ...(from ? { pane: from } : {}), mod: PREVIEW_MOD, props }); }
  catch { run("tab.new", { mod: PREVIEW_MOD, props: { ...props, tab: null } }); }
}
