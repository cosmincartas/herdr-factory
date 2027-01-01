// The budget scenarios seed the explorer by its fields' names, and `herdr-app check` only times the drawing: a seed under a
// name that moved draws an empty list and passes. So each one is drawn here and its rows counted.
import assert from "node:assert/strict";
import { test } from "node:test";

import { host, lists } from "../../../shared/testing/fakes.ts";
import { clockCx } from "../../../shared/testing/clock.ts";
import { scriptedHost } from "../../../shared/testing/scripted.ts";

for (const [scenario, list, rows] of [["tree-50", "tree", 50], ["tree-5000", "tree", 5000], ["found-5000", "find", 5000],
  ["search-4000", "search", 4000], ["parse-long-line", "tree", 1]]) {
  test(`budget/${scenario}: draws its ${rows} rows`, async () => {
    scriptedHost({ checking: () => true });  // as under herdr-app check: no timers, no watch
    const cx = host.inputCx = clockCx();
    const { default: Scenario } = await import(`./budget/${scenario}.js`);
    const explorer = new Scenario();
    explorer.init(undefined, cx);
    assert.deepEqual(lists(explorer.render(cx)).map(l => l.fake.args.slice(0, 2)), [[`herdr-explorer-${list}-rows`, rows]]);
  });
}
