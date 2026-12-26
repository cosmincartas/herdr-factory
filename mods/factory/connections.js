// The Connections page of the Factory screen: the GitHub and Jira Cloud logins that all projects share.
// mods/issues/helper/connections.mjs does the work. An API token reaches it over this computer's
// loopback, never as an argument or in a file.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, home, readTextFile, run, spaces } from "herdr";
import { button, field, stop } from "./ui.js";

export const CONNECTIONS = "@connections"; // a page; no project id has an @
export const LOGIN_FIELDS = ["site", "email", "token"];
const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";
const NO_ANSWER = { ok: false, message: "The helper gave no answer." };
const UNREACHED = { ok: false, message: "Couldn't reach the helper; if a proxy is set, add 127.0.0.1 to NO_PROXY." };
const STATES = { works: "Connected.", rejected: "The login is rejected.", unchecked: "Couldn't check the login.", none: "No login." };

let node = null;
/** A mod can't import another's files: as nodePath() in mods/issues/run-store.js. */
async function nodePath() {
  if (node) return node;
  for (const [shell, flags] of [["/bin/sh", "-c"], ["/bin/zsh", "-lic"], ["/bin/bash", "-lic"]]) {
    const r = await exec(shell, [flags, "command -v node"], { timeout: 15000 }).catch(() => null);
    const p = r?.stdout.trim().split("\n").pop();
    if (r?.code === 0 && p?.startsWith("/")) return (node = p);
  }
  throw new Error("node not found on PATH or in your login shell");
}

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

/** Runs the helper → the line it printed. What exec failed with is never shown: it isn't ours. */
async function helper(args, timeout) {
  let path;
  try { path = await nodePath(); } catch (e) { return { ok: false, message: e.message }; }
  const r = await exec(path, [appHome() + "/mods/issues/helper/connections.mjs", ...args], { timeout }).catch(() => null);
  const answer = parse(r?.stdout);
  return typeof answer?.ok === "boolean" ? answer : NO_ANSWER;
}

/**
 * Starts a helper that waits for the token on a port of its own, and posts it there once the
 * listener has shown the proof that only the helper's 0600 file holds. → the helper's answer.
 */
async function handOver(cx, login, closed) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  let done = null;
  const running = helper(["connect", "--rendezvous", id], 120000).then((answer) => (done = answer));
  const file = `${home()}/.local/share/herdr-factory/connect/${id}.json`;
  let meet = null;
  for (let i = 0; !meet && !done && !closed() && i < 200; i++) { // 10 s
    await cx.sleep(50);
    meet = parse(await readTextFile(file).catch(() => null));
  }
  const { port, ask, proof } = meet ?? {};
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof ask !== "string" || typeof proof !== "string") return done ?? UNREACHED;
  const base = "http://127.0.0.1:" + port, headers = { "X-Herdr-Ask": ask };
  try {
    const ready = await fetch(base + "/ready", { headers });
    if (ready.status !== 200 || ready.url !== base + "/ready" || (await ready.text()) !== proof) return done ?? UNREACHED;
  } catch { return done ?? UNREACHED; }
  // Only while our helper runs: nothing else can hold its port then.
  if (done || closed()) return done ?? NO_ANSWER;
  // The helper's own line says how it went, also when this request fails.
  await fetch(base + "/token", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(login) }).catch(() => {});
  return running;
}

/** What the page knows and does. `view` is the screen (main.js): it holds the text fields. */
export class Logins {
  constructor(view) {
    this.view = view;
    this.list = null; // status's connections; null: not read yet
    this.looking = false; // a status call runs
    this.again = false; // something changed while it ran
    this.connecting = false;
    this.removing = false;
    this.opening = false; // a login terminal
    this.forget();
  }

  /** The notes belong to one visit of the page. */
  forget() {
    this.checkError = "";
    this.connectNote = null; // { ok, text }
    this.removeNote = null; // { key, text }
    this.terminalError = "";
  }

  /** Reads the logins, one call at a time. Not on the timer: each is tried at its provider. */
  check(cx) {
    if (checking()) return;
    if (this.looking) { this.again = true; return; }
    this.looking = true;
    cx.spawn(async (cx) => {
      do {
        this.again = false;
        const r = await helper(["status"], 60000);
        if (this.view.closed) return;
        if (this.again) continue; // this answer is from before the change
        this.checkError = r.ok && Array.isArray(r.connections) ? "" : `Couldn't check the logins. ${r.message ?? NO_ANSWER.message}`;
        if (!this.checkError) { this.list = r.connections; this.prefill(); }
      } while (this.again);
      this.looking = false;
      cx.notify();
    });
    cx.notify();
  }

  /** A rejected Jira login: the form asks for its new token. */
  prefill() {
    const { page, fields } = this.view, bad = this.list.find((c) => c.provider === "jira" && c.state === "rejected");
    if (page !== CONNECTIONS || !bad || fields.site.value() || fields.email.value()) return;
    fields.site.set_value(bad.site);
    fields.email.set_value(bad.email ?? "");
  }

  connect(cx) {
    if (this.connecting || checking()) return;
    const { site, email, token } = this.view.fields;
    // Out of the field before anything waits: only this attempt holds the token.
    const login = { site: site.value(), email: email.value(), token: token.value() };
    token.set_value("");
    this.connecting = true;
    this.connectNote = null;
    cx.spawn(async (cx) => {
      const r = await handOver(cx, login, () => this.view.closed).catch(() => NO_ANSWER);
      this.connecting = false;
      if (this.view.closed) return;
      this.connectNote = r.ok
        ? { ok: true, text: `Connected to ${r.site}.` + (r.saved === "file" ? " No system keyring answered, so the login is in a file only you can read." : "") }
        : { ok: false, text: r.message || NO_ANSWER.message };
      // After a failure they stay; after success, unless something else was typed meanwhile.
      if (r.ok && site.value() === login.site) site.set_value("");
      if (r.ok && email.value() === login.email) email.set_value("");
      this.check(cx);
      cx.notify();
    });
    cx.notify();
  }

  remove(key, cx) {
    if (this.removing) return;
    this.removing = true;
    this.removeNote = null;
    cx.spawn(async (cx) => {
      const r = await helper(["remove", key], 60000);
      this.removing = false;
      if (this.view.closed) return;
      if (r.ok) this.check(cx);
      else this.removeNote = { key, text: r.message || NO_ANSWER.message };
      cx.notify();
    });
  }

  /** Your own OAuth app asks for a client ID: a terminal on this computer does that. */
  terminal(provider, name, host, cx) {
    if (this.opening) return;
    this.opening = true;
    this.terminalError = "";
    cx.spawn(async (cx) => {
      try {
        const argv = [await nodePath(), appHome() + "/mods/issues/helper/auth.mjs", "login", provider, ...(host ? ["--host", host] : []), "--pause"];
        if (this.view.closed || this.view.page !== CONNECTIONS) return;
        const here = spaces().find((s) => s.active);
        if (here && !here.machine) await run("tab.new", { name: "Connect " + name, folder: home(), argv });
        else await run("space.new", { name: "Connect " + name, folder: home(), machine: "", argv });
        this.view.dismiss(); // the screen would cover the terminal
      } catch (e) {
        this.terminalError = "Couldn't open a terminal: " + (e?.message ?? e);
        cx.notify();
      } finally { this.opening = false; }
    });
  }
}

// ---------- drawing ----------

const line = (t, text, color = t.muted) => div().flex_none().text_size(12).text_color(color).child(text);

const heading = (t, title) => div().flex_none().text_size(11.5).font_semibold().text_color(t.muted).child(title);

function source(c) {
  if (c.source === "env") return `From ${c.provider === "jira" ? "JIRA_API_TOKEN" : "GH_TOKEN, GITHUB_TOKEN or GH_ENTERPRISE_TOKEN"} in the environment.`;
  return { gh: "From gh (GitHub CLI).", config: "From tokenCommand or tokenEnv in connectors.json.", oauth: "OAuth login, stored by Herdr factory.", token: "API token, stored by Herdr factory." }[c.source] ?? null;
}

const oauthButton = (logins, t, id, provider, name, host) => h_flex().flex_none()
  .child(button(t, id, "Use your own OAuth app instead", (_e, cx) => logins.terminal(provider, name, host, cx)));

function card(logins, t, c) {
  const bad = c.state === "rejected" || c.state === "unchecked";
  const gh = c.provider === "github" && (c.state === "none" || (c.state === "rejected" && (c.source === "gh" || c.source === "oauth")));
  const host = c.site === "https://github.com" ? "" : " --hostname " + c.site.replace(/^https:\/\//, "");
  const from = source(c);
  return v_flex().id(`login-${c.key}`).flex_none().gap(4).p(10).rounded(8).border(1).border_color(t.border)
    .child(h_flex().flex_none().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().child(c.site))
      .when(c.removable, (el) => el.child(button(t, `logout-${c.key}`, "Remove", (_e, cx) => logins.remove(c.key, cx)))))
    .child(line(t, c.state === "works" && c.account ? `Connected as ${c.account}.` : STATES[c.state] ?? c.state, bad ? t.blocked : t.foreground))
    .when(!!c.email, (el) => el.child(line(t, c.email)))
    .when(!!from, (el) => el.child(line(t, from)))
    .when(!!c.detail, (el) => el.child(line(t, c.detail)))
    .when(c.provider === "jira" && c.state === "rejected" && c.removable, (el) => el.child(line(t, "Enter a new token below.")))
    .when(gh, (el) => el
      .child(line(t, `Run \`gh auth login${host}\` in a terminal, then Check again.`))
      .child(oauthButton(logins, t, `oauth-${c.key}`, "github", "GitHub", c.site)))
    .when(logins.removeNote?.key === c.key, (el) => el.child(line(t, logins.removeNote.text, t.blocked)));
}

function form(view, logins, t) {
  const replaced = (logins.list ?? []).filter((c) => c.provider === "jira" && c.source === "oauth").map((c) => c.site);
  const input = (name, label) => h_flex().flex_none().gap(8).items_center()
    .child(div().w(80).flex_none().text_size(12).child(label))
    .child(field(t, `${name}-field`, view.fields[name], view.editing === name));
  const note = logins.connectNote;
  return v_flex().id("jira-form").flex_none().gap(8)
    .child(input("site", "Site"))
    .child(input("email", "Email"))
    .child(input("token", "API token"))
    .child(h_flex().flex_none().child(div().id("token-page").text_size(12).text_color(t.accent).cursor_pointer()
      .on_mouse_down("left", stop).on_click((_e, cx) => cx.open_url(TOKEN_PAGE)).child("Create an API token at Atlassian")))
    .when(!!replaced.length, (el) => el.child(line(t, `Connecting ${replaced.join(", ")} with a token replaces its OAuth login.`)))
    .child(h_flex().flex_none().child(button(t, "connect", logins.connecting ? "Connecting…" : "Connect", (_e, cx) => logins.connect(cx), true)))
    .when(!!note, (el) => el.child(div().id("connect-note").flex_none().text_size(12).text_color(note.ok ? t.foreground : t.blocked).child(note.text)))
    .child(oauthButton(logins, t, "oauth-jira", "jira", "Jira", null));
}

export function connectionsPage(view, t) {
  const { logins } = view, of = (provider) => (logins.list ?? []).filter((c) => c.provider === provider);
  const section = (title, provider) => v_flex().flex_none().gap(8).child(heading(t, title))
    .children(of(provider).map((c) => card(logins, t, c)));
  return v_flex().id("connections").flex_1().min_h(0).gap(18).py(14).overflow_y_scrollbar()
    .child(h_flex().flex_none().gap(8).items_center()
      .child(div().flex_1().min_w(0).text_color(t.muted).child("Logins are shared by all projects."))
      .child(button(t, "check-again", logins.looking ? "Checking…" : "Check again", (_e, cx) => logins.check(cx))))
    .when(!!logins.checkError, (el) => el.child(div().id("check-error").flex_none().text_color(t.blocked).child(logins.checkError)))
    .when(!!logins.terminalError, (el) => el.child(div().flex_none().text_color(t.blocked).child(logins.terminalError)))
    .child(section("GitHub", "github")
      .when(!!logins.list && !of("github").length, (el) => el
        .child(line(t, "No GitHub source is set up. Run `gh auth login` in a terminal, or:"))
        .child(oauthButton(logins, t, "oauth-github", "github", "GitHub", null))))
    .child(section("Jira Cloud", "jira").child(form(view, logins, t)));
}
