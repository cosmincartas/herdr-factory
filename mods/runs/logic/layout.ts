// What of a layout is on screen, as Herdr's `layout()` describes it.

/** A block of a layout, as far as `showing` reads it. */
export type LayoutNode = { id?: string; type?: string; hidden?: boolean; active?: string | null; children?: LayoutNode[] };

/**
 * Whether the layout shows the block `id`: it and everything above it isn't hidden, and every stack on the way
 * has it in front. A layout that doesn't have it (or none) doesn't show it: a view that must not repeat the other
 * then draws more, never less.
 */
export function showing(node: LayoutNode | null | undefined, id: string): boolean {
  if (!node || node.hidden) return false;
  if (node.id === id) return true;
  const kids = node.children ?? [], front = node.type === "stack" || node.active ? node.active ?? kids[0]?.id : null;
  return kids.some((k) => (front === null || k.id === front) && showing(k, id));
}
