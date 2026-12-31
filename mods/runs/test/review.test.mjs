// Approval gates as a person sees them: Review in place of Answer, the review window in each of its
// states, and the approvals in a run's details.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, host, resetHost, says, settle } from "../../../shared/testing/fakes.mjs";

const { default: Runs } = await import("../main.js");
const STORE = Symbol.for("herdr-factory.runs.v1");

const specs = (rev, more) => ({ id: "specs-" + rev, gate: "specs", rev, title: "Specs", file: "criteria.md", doc: `reviews/specs-${rev}.md`, sha256: "x", at: 1, note: "note " + rev, ...more });
const RUN = {
  id: "a", dir: "/runs/a", created: Date.now() - 60e3, status: "running", text: null, space: "s1", worktree: "/w/a", terminal: "t1", runbookTitle: "Build a feature", reportAt: null, events: [],
  issue: { ref: "Acme/Shop#7", title: "Checkout fails", url: "https://example.com/7" },
  stages: [{ id: "scope", state: "working", started: 2, ended: null, text: "Writing" }], gates: [], review: null, reviews: [],
};
const WAITS = { ...RUN, status: "needs-you", text: "Specs waits for your approval", options: [], asked: 5, answered: null, review: specs(1), reviews: [specs(1, { answer: null })] };
const given = (answer, more) => ({ option: null, text: null, delivered: true, at: 7, review: "specs-1", answer, via: "button", ...more });
/** The run after an answer: still at the gate, or gone on with the history keeping it. */
const answered = (a) => ({ ...WAITS, answered: a, reviews: [specs(1, { answer: a })] });
const wentOn = (a) => ({ ...RUN, reviews: [specs(1, { answer: a })] });
const revised = (a = null) => ({ ...WAITS, asked: 9, review: specs(2), reviews: [specs(1, { answer: a }), specs(2, { answer: null })] });
const LEAD = { address: "t1", state: "live", status: "done", labels: { "factory.run": "a" } };

async function view(props, { runs = [WAITS], files = { "/runs/a/reviews/specs-1.md": "# What gets built", "/runs/a/reviews/specs-2.md": "# Revised" }, terminals = [LEAD], read, list } = {}) {
  const w = { runs, files, sent: [], opened: [], closed: [], commands: [], reply: null, history: [], reads: [], cx: fakeCx() };
  resetHost({
    props: () => props, terminals: () => terminals, panes: () => [{ pane: "p1", terminal: "t1" }],
    spaces: () => [{ id: "s1", folder: "/x", machine: null, active: true }], run: (...a) => { w.commands.push(a); },
    openOverlay: (o) => { w.opened.push(o); }, closeOverlay: (id) => { w.closed.push(id); },
    readTextFile: read ?? (async (path) => w.files[path] ?? null),
    exec: async (cmd, args) => {
      if (args[1] === "command -v node") return { code: 0, stdout: "/bin/node", stderr: "" };
      const [name, ...rest] = cmd === "/bin/node" ? args.slice(1) : [cmd, ...args];
      if (name === "list") { await list; return { code: 0, stdout: JSON.stringify({ runs: w.runs }), stderr: "" }; }
      if (name === "reviews") {
        w.reads.push(rest);
        return w.history instanceof Error ? { code: 1, stdout: "", stderr: w.history.message } : { code: 0, stdout: JSON.stringify({ reviews: w.history }), stderr: "" };
      }
      if (name === "review") {
        w.sent.push(rest);
        const failed = await w.reply?.();
        return failed ? { code: 1, stdout: "", stderr: failed } : { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: name === "stages" ? '{"stages":{}}' : name === "diff" ? '{"diff":""}' : "", stderr: "" };
    },
  });
  const v = new Runs(); v.init(null, w.cx); await settle();
  w.view = v.view;
  w.draw = async () => { v.render(w.cx); await settle(); return v.render(w.cx); };
  w.press = async (id) => { click(await w.draw(), id, w.cx); await settle(); return w.draw(); };
  w.type = (text) => w.view.comment.set_value(text);
  w.relist = async (runs) => {
    w.runs = runs;
    const s = globalThis[STORE]; s.wanted = s.loadedAt + 1; w.cx.timers.find(([ms]) => ms === 2000)[1](w.cx); await settle();
    return w.draw();
  };
  return w;
}
const window = (options) => view({ part: "review", run: "a", overlay: "o1" }, options);
const has = (el, ...texts) => { for (const x of texts) assert.ok(says(el).includes(x), `says "${x}":\n${says(el)}`); };
const lacks = (el, ...texts) => { for (const x of texts) assert.ok(!says(el).includes(x), `doesn't say "${x}":\n${says(el)}`); };
const off = (el, id) => called(byId(el, id), "opacity") !== undefined;
const gone = (el, ...ids) => { for (const id of ids) assert.equal(byId(el, id), null, id); };
const NEVER = () => new Promise(() => {});

const OVERLAY = { mod: "runs", kind: "dialog", modal: true, width: 0.7, height: 0.85 };

for (const part of ["strip", "run", "list"]) {
  test(`${part}: a run at a gate has Review in place of Answer, which opens the window`, async () => {
    const props = part === "list" ? { part, overlay: "o9" } : { part };
    const w = await view(props), el = await w.draw();
    has(el, "Specs waits for your approval", "Review");
    gone(el, "answer");
    click(el, "review", w.cx);
    assert.deepEqual(w.opened, [{ ...OVERLAY, props: { part: "review", run: "a", ...(part === "list" ? { under: "o9" } : {}) } }]);
    assert.deepEqual(w.closed, []); // the screen under it stays
  });

  test(`${part}: Answer stays when nobody knows whether the answer arrived; neither after it`, async () => {
    const w = await view(part === "list" ? { part, overlay: "o9" } : { part }, { runs: [answered(given("approved", { delivered: false }))] });
    let el = await w.draw();
    has(el, "Not sure"); gone(el, "review"); assert.ok(byId(el, "answer"));
    el = await w.relist([answered(given("approved", { at: Date.now() }))]);
    if (part !== "strip") has(el, "Answer sent"); // the strip shows its stages again
    gone(el, "review", "answer");
  });
}

test("strip: the orchestrator has its button when no pane shows it, since Review doesn't lead there", async () => {
  const w = await view({ part: "strip" });
  host.panes = () => [];
  assert.ok(byId(await w.draw(), "lead"));
});

test("window: the document as Markdown without raw HTML, the revision and the note", async () => {
  const w = await window(), el = await w.draw();
  has(el, "Specs, revision 1", "Checkout fails", "note 1", "# What gets built", "Approve", "Add Comment", "Close");
  const doc = all(el).find((x) => x.fake.tag === "markdown");
  assert.deepEqual(called(doc, "raw_html"), [false]);
  assert.deepEqual([off(el, "approve"), off(el, "comment"), byId(el, "send")], [false, false, null]);
  await w.press("close");
  assert.deepEqual([w.closed, w.sent], [["o1"], []]);
});

test("window: loading until the list and the snapshot are read", async () => {
  for (const options of [{ list: NEVER() }, { read: NEVER }]) {
    const el = await (await window(options)).draw();
    has(el, "Loading…");
    if (options.read) assert.ok(off(el, "approve")); else gone(el, "approve");
  }
});

test("window: a missing, unreadable or too long document keeps Approve off and is never cut", async () => {
  const long = "é".repeat(33000);
  for (const [options, ...texts] of [
    [{ files: {} }, "The document isn't there: /runs/a/reviews/specs-1.md"],
    [{ read: async () => { throw new Error("permission denied"); } }, "Couldn't read /runs/a/reviews/specs-1.md: permission denied"],
    [{ files: { "/runs/a/reviews/specs-1.md": long } }, "66000 bytes", "/runs/a/reviews/specs-1.md"],
  ]) {
    const w = await window(options), el = await w.draw();
    has(el, ...texts); lacks(el, "ééé");
    assert.deepEqual([off(el, "approve"), off(el, "comment")], [true, false]);
    await w.press("approve"); assert.deepEqual(w.sent, []);
  }
});

test("window: Approve sends one command; Sending has the buttons off; Approved only once delivered", async () => {
  const w = await window();
  let done; w.reply = () => new Promise((go) => { done = go; });
  let el = await w.press("approve");
  has(el, "Sending… This waits while someone types in the orchestrator's terminal."); lacks(el, "Approved");
  assert.deepEqual([off(el, "approve"), off(el, "comment"), off(el, "close")], [true, true, true]);
  await w.press("approve"); await w.press("close");
  assert.deepEqual([w.sent, w.closed], [[["a", "specs-1", "approve"]], []]);
  el = await w.relist([answered(given(undefined, { delivered: false, claimed: true }))]);
  has(el, "Sending…"); lacks(el, "Approved", "Not sure"); // the claim of this very press
  w.runs = [answered(given("approved"))];
  done(); await settle();
  el = await w.relist(w.runs);
  has(el, "Approved"); gone(el, "approve", "comment");
  el = await w.relist([wentOn(given("approved"))]);
  has(el, "Approved"); lacks(el, "isn't open");
});

test("window: a comment is one argument, whole", async () => {
  const w = await window(), text = "-- it's \"quoted\"\n$(id)\n!and more";
  let el = await w.press("comment");
  assert.ok(all(el).some((x) => x.fake.tag === "input"));
  assert.ok(off(el, "send")); // nothing typed
  w.type(text);
  w.reply = () => { w.runs = [wentOn(given("comment", { text }))]; };
  await w.press("send");
  el = await w.relist(w.runs);
  assert.deepEqual(w.sent, [["a", "specs-1", "comment", "--text", text]]);
  has(el, "Comment sent: the orchestrator revises the document"); gone(el, "send", "approve", "comment");
  assert.ok(!all(el).some((x) => x.fake.tag === "input"));
});

test("window: a comment that is too long isn't sent; Cancel goes back", async () => {
  const w = await window();
  await w.press("comment"); w.type("x".repeat(8001));
  const el = await w.press("send");
  has(el, "At most 8000 characters: this has 8001."); assert.deepEqual(w.sent, []);
  const back = await w.press("cancel");
  assert.ok(byId(back, "approve")); gone(back, "send");
});

test("window: a refused answer says why, keeps the comment and can be tried again", async () => {
  const w = await window();
  await w.press("comment"); w.type("Shorter, please");
  w.reply = async () => "The orchestrator is already working: look at its terminal";
  let el = await w.press("send");
  has(el, "The orchestrator is already working"); lacks(el, "Comment sent", "Sending…");
  assert.deepEqual([off(el, "send"), w.view.comment.value()], [false, "Shorter, please"]);
  w.reply = () => { w.runs = [answered(given("comment"))]; };
  el = await w.press("send");
  assert.equal(w.sent.length, 2);
  el = await w.relist(w.runs);
  has(el, "Comment sent"); lacks(el, "already working");
});

test("window: not delivered or only claimed is never Approved, keeps the comment and leads to the terminal", async () => {
  for (const a of [given("approved", { delivered: false }), { option: null, text: null, delivered: false, at: 7, claimed: true }]) {
    const w = await window();
    await w.press("comment"); w.type("Keep me");
    const el = await w.relist([a.claimed ? { ...WAITS, answered: a } : answered(a)]);
    has(el, "Not sure that your answer arrived: look at the orchestrator's terminal", "Open the orchestrator's terminal");
    lacks(el, "Approved"); gone(el, "approve", "send");
    assert.ok(all(el).some((x) => x.fake.tag === "input"));
    assert.equal(w.view.comment.value(), "Keep me");
  }
});

test("window: a command that fails but left a claim is Not sure, not refused", async () => {
  const w = await window();
  w.reply = () => { w.runs = [{ ...WAITS, answered: { delivered: false, claimed: true, at: 7 } }]; return "timed out"; };
  await w.press("approve");
  const el = await w.relist(w.runs);
  has(el, "Not sure"); lacks(el, "Approved", "timed out");
});

test("window: a newer revision keeps the text and sends nothing until it is shown", async () => {
  const w = await window();
  await w.press("comment"); w.type("About the old one");
  let el = await w.relist([revised()]);
  has(el, "# What gets built", "The orchestrator sent revision 2. Your comment wasn't sent.", "Show revision 2");
  lacks(el, "isn't open");
  assert.ok(off(el, "send"));
  await w.press("send"); assert.deepEqual(w.sent, []);
  el = await w.press("newer");
  has(el, "Specs, revision 2", "# Revised", "note 2"); lacks(el, "wasn't sent");
  assert.equal(w.view.comment.value(), "About the old one");
  await w.press("send");
  assert.deepEqual(w.sent, [["a", "specs-2", "comment", "--text", "About the old one"]]);
});

test("window: after a sent comment the next revision starts empty; another gate is named", async () => {
  const w = await window();
  await w.press("comment"); w.type("Fix it");
  w.reply = () => { w.runs = [revised(given("comment"))]; };
  await w.press("send");
  let el = await w.relist(w.runs);
  has(el, "Comment sent", "The orchestrator sent revision 2."); lacks(el, "wasn't sent");
  el = await w.press("newer");
  assert.deepEqual([w.view.comment.value(), byId(el, "send"), off(el, "approve")], ["", null, false]);
  el = await w.relist([{ ...WAITS, review: { ...specs(1), id: "plan-1", gate: "plan", title: "Implementation plan" } }]);
  has(el, "The orchestrator sent Implementation plan, revision 1.", "Show Implementation plan, revision 1");
});

test("window: answered in the terminal says so", async () => {
  for (const [answer, text] of [["approved", "Approved in the orchestrator's terminal"], ["comment", "Commented there"]]) {
    const w = await window(), el = await w.relist([wentOn(given(answer, { via: "terminal" }))]);
    has(el, text); gone(el, "approve", "comment");
  }
});

test("window: over when the run stopped or no review is open; the comment stays readable", async () => {
  for (const [runs, text] of [[[{ ...RUN, status: "stopped", reviews: WAITS.reviews }], "This run was stopped"], [[{ ...RUN, reviews: WAITS.reviews }], "This review isn't open any more"], [[], "This review isn't open any more"]]) {
    const w = await window();
    await w.press("comment"); w.type("Still here");
    const el = await w.relist(runs);
    has(el, text);
    assert.equal(w.view.comment.value(), "Still here");
    assert.ok(all(el).some((x) => x.fake.tag === "input"));
    if (byId(el, "send")) assert.ok(off(el, "send"));
    await w.press("send").catch(() => {});
    assert.deepEqual(w.sent, []);
  }
});

test("window: the terminal link closes what lies under the window, then itself", async () => {
  const w = await view({ part: "review", run: "a", overlay: "o1", under: "o9" });
  await w.press("lead");
  assert.deepEqual([w.closed, w.commands], [["o9", "o1"], [["pane.focus", { terminal: "t1" }]]]);
});

test("window: Esc closes it, but not while it sends", async () => {
  const w = await window(), esc = async () => called(byId(await w.draw(), "review-window"), "on_key_down")[0]({ key: "escape" }, w.cx);
  w.reply = NEVER;
  await w.press("approve"); await esc(); assert.deepEqual(w.closed, []);
  const other = await window();
  called(byId(await other.draw(), "review-window"), "on_key_down")[0]({ key: "escape" }, other.cx);
  assert.deepEqual(other.closed, ["o1"]);
});

test("details: approvals and comments with their time, and never approved unless delivered", async () => {
  const comment = "y".repeat(500);
  const reviews = [
    specs(1, { answer: given("comment", { text: "Add a limit\nand a test" }) }),
    specs(2, { answer: given("approved", { via: "terminal", at: new Date(2026, 11, 28, 9, 5).getTime() }) }),
    specs(3, { answer: given("approved", { delivered: false }) }),
    specs(4, { answer: given("comment", { text: comment, file: "reviews/specs-4.answer.md" }) }),
    specs(5, { answer: null }),
  ];
  const events = [{ type: "gate", gate: "specs", rev: 3, text: "new", at: 1 }, { type: "review", review: "specs-3", answer: "approved", delivered: false, at: 2 }];
  const w = await view({ part: "list", overlay: "o1" }, { runs: [{ ...RUN, id: "none" }] });
  w.history = reviews;
  const el = await w.relist([{ ...RUN, reviews, events, reviewsVersion: 9 }]);
  has(el, "Approvals", "Specs, revision 1: commented", "Add a limit\nand a test", "Specs, revision 2: approved", "2026-12-28 09:05 in the orchestrator's terminal",
    "Specs, revision 3: not sure that the answer arrived", "All of it: /runs/a/reviews/specs-4.answer.md", "specs waits for approval: new", "specs-3 not sure that the answer arrived");
  lacks(el, "revision 3: approved", "specs-3 approved", "revision 5");
});

test("window: a draft that differs from the delivered comment is kept: after a refusal, and when text is added while it sends", async () => {
  // Refused, edited, then answered with another comment in the terminal.
  const refused = await window();
  await refused.press("comment"); refused.type("Mine");
  refused.reply = async () => "The orchestrator is already working: look at its terminal";
  await refused.press("send");
  refused.type("Mine, and more");
  let el = await refused.relist([revised(given("comment", { via: "terminal", text: "Another" }))]);
  has(el, "Commented there", "Your comment wasn't sent.");
  assert.ok(byId(el, "cancel") === null && all(el).some((x) => x.fake.tag === "input"));
  await refused.press("newer");
  assert.equal(refused.view.comment.value(), "Mine, and more");

  // The command ended without knowing whether it arrived, and another comment from the terminal is the one that counts.
  const unsure = await window();
  await unsure.press("comment"); unsure.type("Mine");
  unsure.reply = () => { unsure.runs = [answered(given("comment", { delivered: false }))]; };
  await unsure.press("send");
  await unsure.relist(unsure.runs);
  await unsure.relist([revised(given("comment", { via: "terminal", text: "Another" }))]);
  await unsure.press("newer");
  assert.equal(unsure.view.comment.value(), "Mine");

  // The same text as submitted, after a refusal: still not this window's delivery.
  const same = await window();
  await same.press("comment"); same.type("Mine");
  same.reply = async () => "Refused";
  await same.press("send");
  await same.relist([revised(given("comment", { via: "terminal", text: "Another" }))]);
  await same.press("newer");
  assert.equal(same.view.comment.value(), "Mine");

  const slow = await window();
  await slow.press("comment"); slow.type("First");
  let done; slow.reply = () => new Promise((go) => { done = go; });
  await slow.press("send");
  slow.type("First, and second");
  await slow.relist([revised(given("comment", { text: "First" }))]);
  done(); await settle();
  el = await slow.draw();
  has(el, "Comment sent", "Your comment wasn't sent.");
  assert.ok(all(el).some((x) => x.fake.tag === "input"));
  await slow.press("newer");
  assert.equal(slow.view.comment.value(), "First, and second");
  assert.deepEqual(slow.sent, [["a", "specs-1", "comment", "--text", "First"]]);
});

test("window: the terminal link and Show revision are off while it sends", async () => {
  const w = await view({ part: "review", run: "a", overlay: "o1", under: "o9" });
  await w.press("comment"); w.type("Keep me");
  let done; w.reply = () => new Promise((go) => { done = go; });
  let el = await w.press("send");
  assert.ok(off(el, "lead"));
  el = await w.press("lead");
  assert.deepEqual([w.closed, w.commands], [[], []]);
  el = await w.relist([revised()]);
  assert.ok(off(el, "newer"));
  await w.press("newer");
  has(await w.draw(), "Specs, revision 1");
  done("Not sent"); await settle();
  el = await w.draw();
  has(el, "Not sent"); assert.ok(!off(el, "lead"));
  await w.press("lead");
  assert.deepEqual(w.closed, ["o9", "o1"]);
});

test("window: the run went on before the refresh and the list dropped the review: the history labels it", async () => {
  for (const runs of [[{ ...revised(), short: true, reviews: [specs(2, { answer: null })] }], []]) {
    const w = await window();
    await w.press("comment"); w.type("Fix it");
    w.history = [specs(1, { answer: given("comment", { text: "Fix it", file: "reviews/specs-1.answer.md" }) })];
    w.reply = () => { w.runs = runs; };
    await w.press("send");
    let el = await w.relist(runs);
    has(el, "Comment sent: the orchestrator revises the document");
    lacks(el, "Sending…", "wasn't sent", "isn't open");
    assert.deepEqual(w.reads.at(-1), ["a"]);
    if (!runs.length) continue;
    await w.press("newer");
    assert.equal(w.view.comment.value(), "");
  }
  // Answered elsewhere and unreadable history: the error shows.
  const w = await window();
  w.history = new Error("reviews broke");
  has(await w.relist([{ ...revised(), reviews: [specs(2, { answer: null })] }]), "Couldn't read what was answered: reviews broke");
  // While the list still has the review, nothing else is read.
  const listed = await window();
  await listed.relist([wentOn(given("approved"))]);
  assert.deepEqual(listed.reads, []);
});

test("details: the complete history of the selected run, read when it opens and when its reviews change", async () => {
  const cut = "z".repeat(200), whole = "z".repeat(500);
  const last = specs(2, { answer: given("approved") });
  const run = { ...RUN, short: true, reviews: [last], reviewsVersion: 4 };
  const w = await view({ part: "list", overlay: "o1" }, { runs: [{ ...RUN, id: "none" }] });
  assert.deepEqual(w.reads, []); // a run without reviews has no history
  w.history = [specs(1, { answer: given("comment", { text: whole, file: "reviews/specs-1.answer.md" }) }), last];
  let el = await w.relist([run]);
  has(el, "Specs, revision 1: commented", whole, "All of it: /runs/a/reviews/specs-1.answer.md", "Specs, revision 2: approved");
  await w.relist([{ ...run, text: "changed" }]);
  assert.deepEqual(w.reads, [["a"]]);

  w.history = new Error("reviews broke");
  const next = specs(3, { answer: given("comment", { text: cut }) });
  el = await w.relist([{ ...run, reviews: [next], reviewsVersion: 6 }]);
  assert.equal(w.reads.length, 2);
  has(el, "Couldn't read all of them: reviews broke", "Specs, revision 3: commented", cut, "Stages", "Checkout fails");
  lacks(el, "All of it"); // only the history knows which file has it
});

test("details: an answer to a review the list has dropped is read: the list's version of the history changed", async () => {
  const run = { ...RUN, short: true, reviews: [specs(2, { answer: null })], reviewsVersion: 2 };
  const w = await view({ part: "list", overlay: "o1" }, { runs: [{ ...RUN, id: "none" }] });
  w.history = [specs(1, { answer: null }), ...run.reviews];
  lacks(await w.relist([run]), "Approvals");
  w.history = [specs(1, { answer: given("comment", { text: "Arrived late" }) }), ...run.reviews];
  has(await w.relist([{ ...run, reviewsVersion: 3 }]), "Specs, revision 1: commented", "Arrived late");
  assert.equal(w.reads.length, 2);
});

test("details: a claim that comes or goes without an event shows from the list, without another read", async () => {
  const run = { ...RUN, ...WAITS, short: true, reviewsVersion: 1 };
  const claim = given("comment", { text: "On its way", delivered: false, claimed: true });
  const claimed = { ...run, answered: claim, reviews: [specs(1, { answer: claim })] };
  const w = await view({ part: "list", overlay: "o1" }, { runs: [{ ...RUN, id: "none" }] });
  w.history = run.reviews;
  lacks(await w.relist([run]), "Approvals");
  has(await w.relist([claimed]), "Specs, revision 1: not sure that the answer arrived", "On its way");
  lacks(await w.relist([run]), "Approvals", "On its way"); // refused: the claim is removed, and no event says so
  assert.equal(w.reads.length, 1);
});

test("details: a claim that only the history read has isn't shown: it can be gone already", async () => {
  const run = { ...RUN, ...WAITS, short: true, reviewsVersion: 1 };
  const claim = given("comment", { text: "Sent again", delivered: false, claimed: true });
  const w = await view({ part: "list", overlay: "o1" }, { runs: [{ ...RUN, id: "none" }] });
  w.history = [specs(1, { answer: claim })]; // begun after the list, and refused before the next one
  lacks(await w.relist([run]), "Approvals", "Sent again");
  lacks(await w.relist([{ ...run, text: "changed" }]), "Approvals", "Sent again");
  assert.equal(w.reads.length, 1);
});
