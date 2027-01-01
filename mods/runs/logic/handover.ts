// The checks of the hand-over form: what keeps a run from starting.

import type { HandOptions, OfferedRunbook } from "../../../shared/runs/contract.ts";

export const MAX_GOAL = 4000; // as in helper/lifecycle.ts

/** What keeps it from starting, as sentences. */
export const blockersOf = (i: HandOptions | null): string[] => (i ? [...(i.problem ? [i.problem] : []), ...i.missing] : []);

/** What the person chose and typed. `book`: the runbook named `chosen`; `onDefault`: they ticked the default branch. */
type Form = { looking: boolean; goal: string; chosen: string | null; book: OfferedRunbook | undefined; onDefault: boolean };

/** Whether Start can be pressed. */
export function canStart(i: HandOptions | null, { looking, goal, chosen, book, onDefault }: Form): boolean {
  const text = goal.trim();
  return Boolean(i?.tree && !looking && !blockersOf(i).length && !book?.gatesError && !i.tree.changed && text && text.length <= MAX_GOAL && chosen && (!i.tree.isDefault || onDefault));
}
