// Budget scenario: a 50-row tree renders inside the host's render budget (C-0b).
//
// `sh test/budget.sh tree-50` bundles this file as the mod's main.js. It seeds the tree after
// super.init() because init returns early while checking() is true (herdr-app check): the timers and the folder watch never start under check.
import Explorer from "../../main.ts";

export default class Tree50 extends Explorer {
  init(props, cx) {
    super.init(props, cx);
    this.place.root = "/tmp/herdr-explorer-budget/tree-50";
    this.place.gen = 1;
    this.tree.entries = new Map([["", Array.from({ length: 50 }, (_, i) => ({
      name: `file-${String(i).padStart(2, "0")}.js`,
      dir: false,
    }))]]);
    this.tree.cursor = "file-00.js";
  }
}
