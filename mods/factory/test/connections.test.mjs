// The Connections page: what it shows, and how a token reaches the helper. The helper and the loopback
// are fakes: nothing runs and nothing leaves this test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { all, byId, called, click, fakeCx, says, settle } from "../../../shared/testing/fakes.ts";
import { FILE, file, host, project, repo, world } from "./world.mjs";

const { default: Factory } = await import("../main.ts");

const TOKEN = "ATATT-secret-token";
const SITE = "https://acme.atlassian.net";
const HELPER = "/app/mods/issues/helper/connections.mjs";
const github = (more) => ({ key: "github:github.com", provider: "github", site: "https://github.com", source: "gh", state: "works", account: "octo", email: null, detail: null, removable: false, ...more });
const jira = (more) => ({ key: "jira:acme.atlassian.net", provider: "jira", site: SITE, source: "token", state: "works", account: "Me", email: "me@acme.com", detail: null, removable: true, ...more });

/** The screen with a fake helper: `h.connections` is what status prints, `h.connect` and `h.remove` likewise. */
async function open(more = {}) {
  const w = world({ files: more.files, folders: more.folders });
  const h = {
    w, connections: [github()], execs: [], fetches: [], closed: [], opened: [], ran: [],
    connect: { ok: true, key: jira().key, site: SITE, kind: "token", account: "Me", gateway: false, saved: "keyring", sourceAdded: true },
    remove: { ok: true, removed: true }, proof: "proof", exit: null, hold: null, ...more,
  };
  const print = (answer) => ({ code: answer.ok ? 0 : 1, stdout: JSON.stringify(answer) + "\n", stderr: "" });
  const real = host.exec;
  host.exec = async (command, args, options) => {
    h.execs.push([command, ...args]);
    if (command === "/bin/sh") return { code: 0, stdout: "/usr/bin/node\n", stderr: "" };
    if (command !== "/usr/bin/node") return real(command, args, options);
    const [, verb, , id] = args;
    if (verb === "remove") return print(h.remove);
    if (verb === "status") {
      const now = print({ ok: true, connections: h.connections }); // as it was when asked
      await h.hold;
      return now;
    }
    w.files.set(`/home/me/.local/share/herdr-factory/connect/${id}.json`, JSON.stringify({ port: 40000, ask: "ask", proof: "proof" }));
    return new Promise((done) => { h.exit = (answer) => done(print(answer)); });
  };
  globalThis.fetch = async (url, options = {}) => {
    h.fetches.push([url, options]);
    if (url.endsWith("/ready")) { await h.ready; return { status: 200, url, text: async () => h.proof }; }
    h.exit(h.connect);
    return { status: 202, url, text: async () => "{}" };
  };
  host.props = () => ({ overlay: "o1" });
  host.closeOverlay = (id) => h.closed.push(id);
  host.run = (name, args) => h.ran.push([name, args]);
  const cx = fakeCx(), view = new Factory();
  cx.bind_keys = () => {};
  cx.sleep = globalThis.fakeInputCx.sleep = () => new Promise(setImmediate); // Enter in a field brings its own cx
  cx.open_url = (url) => h.opened.push(url);
  cx.timer.every = (ms, f) => { cx.timers.push([ms, f]); return { cancel() {} }; };
  view.init({}, cx);
  await settle();
  const draw = () => view.render(cx);
  const tap = async (id) => { assert.ok(byId(draw(), id), "no " + id); click(draw(), id, cx); await settle(); };
  const state = (name) => all(byId(draw(), name + "-field")).find((x) => x.fake.tag === "input").fake.args[0];
  const fill = (values = {}) => {
    for (const [name, value] of Object.entries({ site: SITE, email: "me@acme.com", token: TOKEN, ...values })) state(name).set_value(value);
  };
  const values = () => ["site", "email", "token"].map((name) => state(name).value());
  const text = (id) => (byId(draw(), id) ? says(byId(draw(), id)) : null);
  const helped = (verb) => h.execs.filter((e) => e[1] === HELPER && e[2] === verb);
  return Object.assign(h, { cx, view, draw, tap, state, fill, values, text, helped });
}
const openPage = async (more) => { const s = await open(more); await s.tap("menu-connections"); return s; };
/** Whether the token is kept anywhere under an object's fields. */
const holds = (value, seen = new Set()) => {
  if (typeof value === "string") return value.includes(TOKEN);
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((v) => holds(v, seen));
};

test("the menu's foot opens Connections: the logins are asked for then, not by the poll", async () => {
  const s = await open();
  assert.deepEqual(s.helped("status"), []);
  await s.tap("menu-connections");
  assert.ok(byId(s.draw(), "page-connections"));
  assert.match(s.text("login-github:github.com"), /github\.com\n[^]*Connected as octo\.\n[^]*From gh \(GitHub CLI\)/);
  assert.equal(byId(s.draw(), "logout-github:github.com"), null);
  assert.ok(byId(s.draw(), "token-field"));
  assert.equal(s.helped("status").length, 1);
  s.cx.timers[0][1](s.cx);
  await settle();
  assert.equal(s.helped("status").length, 1);
});

test("Connect: the token goes to the helper over loopback once, and nowhere else", async () => {
  const s = await openPage({ connections: [] });
  s.fill();
  s.connections = [jira()];
  click(s.draw(), "connect", s.cx);
  assert.equal(s.state("token").value(), "", "emptied before anything waits");
  assert.equal(holds(s.view), false);
  await settle();
  const [[, , , , id]] = s.helped("connect");
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.deepEqual(s.fetches.map(([url, o]) => [url, o.method ?? "GET", o.headers["X-Herdr-Ask"]]),
    [["http://127.0.0.1:40000/ready", "GET", "ask"], ["http://127.0.0.1:40000/token", "POST", "ask"]]);
  assert.equal(s.fetches[1][1].headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(s.fetches[1][1].body), { site: SITE, email: "me@acme.com", token: TOKEN });
  assert.doesNotMatch(JSON.stringify([s.execs, s.w.writes, [...s.w.files], s.fetches.map(([url]) => url)]), new RegExp(TOKEN));
  assert.equal(holds(s.view), false);
  assert.match(s.text("connect-note"), /Connected to https:\/\/acme\.atlassian\.net\./);
  assert.deepEqual(s.values(), ["", "", ""]);
  assert.equal(s.helped("status").length, 2);
  assert.match(s.text("login-jira:acme.atlassian.net"), /Connected as Me\.\n[^]*API token/);
});

test("a login kept in the file says so; Enter in a field connects too", async () => {
  const s = await openPage();
  s.connect = { ...s.connect, saved: "file" };
  s.fill();
  s.state("token").tell("submit");
  await settle();
  assert.match(s.text("connect-note"), /keyring.*file only you can read/);
});

test("a failed Connect shows the helper's sentence; site and email stay", async () => {
  const s = await openPage();
  for (const [error, message] of [["rejected", "Atlassian rejected this login."], ["site", "No Jira Cloud site there."], ["network", "Couldn't reach Atlassian."], ["scope", "This token needs read:jira-work."]]) {
    s.connect = { ok: false, error, message };
    s.fill();
    await s.tap("connect");
    assert.equal(s.text("connect-note"), "✕\n" + message);
    assert.deepEqual(s.values(), [SITE, "me@acme.com", ""]);
  }
});

test("two clicks start one attempt", async () => {
  const s = await openPage();
  s.fill();
  click(s.draw(), "connect", s.cx);
  click(s.draw(), "connect", s.cx);
  await settle();
  assert.equal(s.helped("connect").length, 1);
  assert.equal(s.fetches.length, 2);
});

test("a listener that can't show the proof, or a helper that already ended, never gets the token", async () => {
  const wrong = await openPage({ proof: "someone else" });
  wrong.fill();
  await wrong.tap("connect");
  assert.equal(wrong.fetches.length, 1);
  assert.match(wrong.text("connect-note"), /Couldn't reach the helper.*NO_PROXY/);

  const ended = await openPage();
  let answer;
  ended.ready = new Promise((done) => { answer = done; });
  ended.fill();
  await ended.tap("connect");
  ended.exit({ ok: false, error: "handoff", message: "No token arrived." });
  await settle();
  answer();
  await settle();
  assert.equal(ended.fetches.length, 1);
  assert.equal(ended.text("connect-note"), "✕\nNo token arrived.");
});

test("what exec or the helper threw is never shown", async () => {
  const s = await openPage();
  const real = host.exec;
  host.exec = async (command, args, options) => {
    if (args[1] === "connect") throw new Error("boom " + TOKEN);
    return real(command, args, options);
  };
  s.fill();
  await s.tap("connect");
  assert.equal(s.text("connect-note"), "✕\nThe helper gave no answer.");
  host.exec = async () => ({ code: 1, stdout: "", stderr: "trace " + TOKEN });
  await s.tap("check-again");
  assert.equal(s.text("check-error"), "✕\nCouldn't check the logins. The helper gave no answer.");
  assert.doesNotMatch(says(s.draw()), new RegExp(TOKEN));
});

test("a rejected Jira login fills in the form for a new token", async () => {
  const s = await openPage({ connections: [github(), jira({ state: "rejected", account: null })] });
  assert.match(s.text("login-jira:acme.atlassian.net"), /rejected[^]*Enter a new token below/);
  assert.deepEqual(s.values(), [SITE, "me@acme.com", ""]);
});

test("each card says where its login is from; an OAuth login is replaced by a token, and the form says so", async () => {
  const s = await openPage({ connections: [
    github({ source: "env" }),
    jira({ source: "oauth", email: null }),
    jira({ key: "jira:b.atlassian.net", site: "https://b.atlassian.net", source: "config", state: "unchecked", account: null, removable: false, detail: "The command failed." }),
  ] });
  assert.match(s.text("login-github:github.com"), /GH_TOKEN/);
  assert.match(s.text("login-jira:acme.atlassian.net"), /OAuth/);
  assert.match(s.text("login-jira:b.atlassian.net"), /Couldn't check the login\.\n[^]*tokenCommand[^]*The command failed\./);
  assert.match(s.text("jira-form"), /https:\/\/acme\.atlassian\.net with a token replaces its OAuth login/);
  assert.equal(byId(s.draw(), "logout-jira:b.atlassian.net"), null);
  assert.ok(byId(s.draw(), "logout-jira:acme.atlassian.net"));
});

test("GitHub without a login: gh auth login, or your own OAuth app in a terminal", async () => {
  const s = await openPage({ connections: [github({ source: null, state: "none", account: null }), github({ key: "github:git.acme.com", site: "https://git.acme.com", source: null, state: "none", account: null })] });
  assert.match(s.text("login-github:github.com"), /Run `gh auth login` in a terminal/);
  assert.match(s.text("login-github:git.acme.com"), /gh auth login --hostname git\.acme\.com/);
  await s.tap("oauth-github:git.acme.com");
  assert.deepEqual(s.ran, [["space.new", { name: "Connect GitHub", folder: "/home/me", machine: "", argv: ["/usr/bin/node", "/app/mods/issues/helper/auth.mjs", "login", "github", "--host", "https://git.acme.com", "--pause"] }]]);
  assert.deepEqual(s.closed, ["o1"]);
});

test("Jira: your own OAuth app opens the terminal login, and the link opens Atlassian's token page", async () => {
  const s = await openPage();
  await s.tap("token-page");
  assert.deepEqual(s.opened, ["https://id.atlassian.com/manage-profile/security/api-tokens"]);
  host.spaces = () => [{ id: "s0", active: true, tabs: [] }];
  await s.tap("oauth-jira");
  assert.deepEqual(s.ran, [["tab.new", { name: "Connect Jira", folder: "/home/me", argv: ["/usr/bin/node", "/app/mods/issues/helper/auth.mjs", "login", "jira", "--pause"] }]]);
  assert.deepEqual(s.closed, ["o1"]);
});

test("Remove: a keyring that keeps the login is said and the row stays; else the logins are read again", async () => {
  const s = await openPage({ connections: [jira()] });
  s.remove = { ok: false, error: "keyring", message: "The keyring couldn't delete it." };
  await s.tap("logout-jira:acme.atlassian.net");
  assert.match(s.text("login-jira:acme.atlassian.net"), /The keyring couldn't delete it\./);
  assert.equal(s.helped("status").length, 1);
  s.remove = { ok: true, removed: true };
  s.connections = [jira({ source: null, state: "none", account: null, removable: false })];
  await s.tap("logout-jira:acme.atlassian.net");
  assert.deepEqual(s.helped("remove").at(-1).slice(2), ["remove", "jira:acme.atlassian.net"]);
  assert.match(s.text("login-jira:acme.atlassian.net"), /No login\./);
  assert.doesNotMatch(s.text("connections"), /couldn't delete/);
});

test("a change during a check is looked at again, one call at a time", async () => {
  const s = await openPage({ connections: [jira()] });
  let release;
  s.hold = new Promise((done) => { release = done; });
  await s.tap("check-again");
  s.connections = [];
  await s.tap("logout-jira:acme.atlassian.net");
  assert.equal(s.helped("status").length, 2);
  s.hold = null;
  release();
  await settle();
  assert.equal(s.helped("status").length, 3);
  assert.equal(byId(s.draw(), "login-jira:acme.atlassian.net"), null);
});

test("the token field is emptied when leaving the page, with Escape and when the screen closes", async () => {
  const s = await openPage();
  const token = s.state("token");
  for (const leave of [() => s.tap("nav-dashboard"), () => { token.focus(); s.view.escape(s.cx); }, () => s.view.escape(s.cx), () => s.view.close(s.cx)]) {
    if (!byId(s.draw(), "token-field")) await s.tap("menu-connections");
    token.set_value(TOKEN);
    await leave();
    assert.equal(token.value(), "");
  }
});

test("what arrives after the page was left brings nothing back", async () => {
  const s = await openPage();
  let release;
  s.hold = new Promise((done) => { release = done; });
  await s.tap("check-again");
  s.connections = [jira({ state: "rejected" })];
  s.connect = { ok: false, error: "rejected", message: "Rejected." };
  s.fill({ site: "", email: "" });
  await s.tap("connect");
  await s.tap("nav-dashboard");
  s.hold = null;
  release();
  await settle();
  assert.ok(byId(s.draw(), "page-dashboard"));
  assert.equal(byId(s.draw(), "connections"), null);
  await s.tap("menu-connections");
  assert.equal(byId(s.draw(), "connect-note"), null);
});

test("a screen that closed sends no token and changes nothing", async () => {
  const s = await openPage();
  let answer;
  s.ready = new Promise((done) => { answer = done; });
  s.fill();
  await s.tap("connect");
  const redraws = s.cx.redraws;
  s.view.close(s.cx);
  answer();
  await settle();
  assert.equal(s.fetches.length, 1);
  assert.equal(s.cx.redraws, redraws);
  assert.deepEqual(s.values(), [SITE, "me@acme.com", ""]);
});

test("its ids: one Connections item, outside the scrolling menu", async () => {
  const s = await open();
  assert.equal(all(s.draw()).filter((x) => called(x, "id")?.[0] === "menu-connections").length, 1);
  assert.equal(byId(byId(s.draw(), "factory-menu"), "menu-connections"), null);
});

/** Escape as Herdr sends it: to the screen's binding. */
const escape = async (s) => { called(byId(s.draw(), "factory"), "on_action")[1]({}, s.cx); await settle(); };

test("the token field is masked, and emptied by a change of tab and by every Escape outside a dialog", async () => {
  const s = await openPage({ files: { [FILE]: file(project("app")) }, folders: { "/code/app": repo("/code/app") } });
  const token = s.state("token");
  assert.equal(token.masked, true);
  await s.tap("project-app");
  for (const tab of ["tab-setup", "tab-issues"]) {
    token.set_value(TOKEN);
    await s.tap(tab);
    assert.equal(token.value(), "", tab);
  }
  token.set_value(TOKEN);
  await escape(s);
  assert.equal(token.value(), "", "on another page");
  s.closed.length = 0;
  await s.tap("menu-connections");
  s.state("site").focus();
  s.state("site").set_value(SITE);
  token.set_value(TOKEN);
  await escape(s);
  assert.deepEqual([s.state("site").value(), token.value(), s.closed], ["", "", []], "also when the Escape leaves another field");
});

test("an Escape that closes a dialog opened from Connections keeps the token", async () => {
  const s = await openPage();
  s.fill();
  await s.tap("projects-add");
  assert.ok(byId(s.draw(), "add-project"));
  await escape(s);
  assert.equal(byId(s.draw(), "add-project"), null);
  assert.deepEqual([s.values(), s.closed], [[SITE, "me@acme.com", TOKEN], []]);
});

test("the site and the email are kept while another page is shown", async () => {
  const s = await openPage();
  s.fill();
  await s.tap("nav-dashboard");
  await s.tap("menu-connections");
  assert.deepEqual(s.values(), [SITE, "me@acme.com", ""]);
});
