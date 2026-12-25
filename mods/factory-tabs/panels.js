// Which panels the tab row offers for a space, when it opens, closes or remembers one, and when the
// run strip shows.
// Pure, so node can test it: main.js reads the facts and carries out the plan.

const OWN = ["run", "issue"]; // only for a space with a factory run
const own = id => OWN.includes(id);

/** The panels of a space, in order. `enabled`: those of every space. `inLayout`: what the layout has. */
export function offeredPanels(run, enabled, inLayout) {
  const mine = run ? ["run", ...(run.issue ? ["issue"] : [])] : [];
  return [...mine.filter(id => inLayout.includes(id)), ...enabled];
}

/**
 * What to do with the panel now.
 *   space, before    the shown space, and the one of the last plan (undefined at start)
 *   now, stored      the panel that shows (null: none), and the space's remembered one
 *   loaded, run      whether the runs are known yet, and the space's run
 *   opened           runs whose tab has opened by itself
 *   waiting          an earlier command hasn't shown its effect yet
 *   dropped          what the last plan already tried to close
 * → { space, dropped, waiting }, to pass in again, and what to do:
 *   show    open this panel, or close it with null; undefined leaves it
 *   save    remember this for the space; undefined leaves its memory
 *   opened  the run whose tab may not open by itself again
 */
export function planPanel({ space, before, now, stored, loaded, run, offered, opened, waiting, dropped = null }) {
  // The run's own panels can't be judged yet: come back to this space once the runs are known.
  if (space !== before && before !== undefined && !loaded && own(stored)) return { space: before, dropped, waiting };

  const isNew = Boolean(run) && ["running", "needs-you"].includes(run.status) && offered.includes("run") && !opened.includes(run.id);
  const plan = { space, dropped: null, waiting: false, ...(isNew ? { opened: run.id } : {}) };
  const want = offered.includes(stored) ? stored : isNew ? "run" : null;
  if (space !== before) {
    // The first space follows the saved layout clicks: only a switch restores its panel.
    if (before !== undefined && want !== now) return { ...plan, show: want };
  } else if (waiting) return { space, dropped, waiting };

  // The run is gone, or it has no issue. Close once: a layout that refuses isn't asked again and again.
  if (loaded && own(now) && !offered.includes(now)) {
    const key = `${space} ${now}`;
    return { ...plan, dropped: key, ...(dropped === key ? {} : { show: want }) };
  }
  if (isNew && now === null) return { ...plan, show: "run" };
  if (!loaded && (own(now) || own(stored))) return plan;
  // Keep choices for panels available in a different composition.
  if (now !== null || typeof stored !== "string" || offered.includes(stored)) plan.save = now;
  return plan;
}

/** Whether the run strip should show, or null to leave it alone. `option`: the layout's run_strip. */
export const wantsStrip = ({ loaded, run, option }) => (!loaded || option === "tab" ? null : Boolean(run));

/**
 * Brings a layout node that only the tab row shows and hides to what is wanted.
 *   want    true, false, or null for not known
 *   shown   what the layout says now
 *   asked   what the last plan returned (null at start)
 * → { asked, send }: send true shows the node, false hides it, undefined does nothing.
 * It asks once. A command that hasn't landed yet and one the layout refused look the same here, and
 * asking again on each redraw would loop; it asks again once `want` has changed or was reached.
 */
export function planNode({ want, shown, asked = null }) {
  if (want === null || want === shown) return { asked: null };
  return asked === want ? { asked } : { asked: want, send: want };
}
