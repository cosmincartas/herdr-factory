// Each page and dialog of the Factory gets only what it names: none takes the screen, and each one opens
// without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { byId, called, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { host, world } from "./world.mjs";

const { Configuration } = await import("../views/configuration.ts");

const VIEWS = new URL("../views/", import.meta.url);
// The views that still take the screen; the list only gets shorter.
const TO_MOVE = ["add-project.ts", "connections.ts", "dashboard-tab.ts", "issue-tab.ts", "setup.ts", "start-from.ts", "start-work.ts"];

/** Whether a file imports main.ts, its type included, or takes the screen: as `view`, or typed `Factory`. */
function takesScreen(name) {
  const code = readFileSync(new URL(name, VIEWS), "utf8").replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "");
  return /["'][./]*\/main(\.[jt]s)?["']|\bview\s*\??[.:,)]|:\s*Factory\b/.test(code);
}

test("no view imports main.ts or takes the screen", () => {
  assert.deepEqual(readdirSync(VIEWS).filter(takesScreen).sort(), TO_MOVE);
});

test("the Configuration page without the screen: shown reads the gates, a switch saves one, forget drops the notes", async () => {
  const w = world(), cx = fakeCx(), t = host.theme(), ran = [];
  let closed = false, on = false, why = "";
  w.helper = (args) => {
    ran.push(args.slice(1).join(" "));
    if (args[2] === "set") {
      if (why) return { code: 1, stderr: why };
      on = args[5] === "on";
    }
    const gate = { id: "specs", title: "Specs", stage: "plan", file: "criteria.md", on };
    return { code: 0, stderr: "", stdout: JSON.stringify({ file: "gates.json", error: null, runbooks: [{ name: "feature", title: "Feature", error: null, gates: [gate] }] }) };
  };
  const page = new Configuration({ closed: () => closed });
  const $ = (id) => byId(page.draw(t), id);
  const flip = async () => { called($("gate-feature-specs"), "on_change")[0](true, cx); await settle(); };
  page.shown(cx);
  await settle();
  assert.match(says($("gates-feature")), /Specs/);
  await flip();
  assert.deepEqual(ran, ["gates", "gates set feature specs on"]);
  why = "the disk is full";
  await flip();
  assert.match(says($("gates-save-error")), /the disk is full/);
  page.forget();
  assert.equal($("gates-save-error"), null);
  closed = true;
  const redraws = cx.redraws;
  page.check(cx);
  await settle();
  assert.equal(cx.redraws, redraws + 1, "only the read's start");
});
