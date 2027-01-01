// The Connections page of the Factory screen: the GitHub and Jira Cloud logins that all projects share.
// mods/issues/helper/connections.ts does the work. An API token reaches it over this computer's
// loopback, never as an argument or in a file.

import { div } from "gpui-kit";
import type { AsyncContext, Color, Context, NativeElement } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import type { InputState } from "gpui-base";
import { appHome, checking, exec, home, readTextFile, run, spaces } from "herdr";
import { shown } from "../logic/issues.ts";
import type { Connected, Connection, ConnectionsAnswer, Failed, Rendezvous, Status } from "../../../shared/issues/contract.ts";
import { record } from "../../../shared/runs/contract.ts";
import { nodePath } from "../../../shared/runs/store.ts";
import { field } from "./ui.ts";
import type { Keyboard } from "./ui.ts";
import { button, errorLine, heading, quiet, stop } from "../../../shared/ui/elements.ts";
import type { Theme } from "../../../shared/ui/elements.ts";
import { messageOf, quote } from "../../../shared/ui/text.ts";

// QuickJS has it; Herdr's types don't name it.
declare const crypto: { getRandomValues(bytes: Uint8Array): Uint8Array };

export const CONNECTIONS = "@connections"; // a page; no project id has an @
const TOKEN_PAGE = "https://id.atlassian.com/manage-profile/security/api-tokens";
/**
 * The line a run of connections.mjs printed. Only `ok` and `message` are looked at when it is read (isAnswer): the other
 * fields of the contract's answers stay unknown until they are checked.
 */
type Answer = Pick<ConnectionsAnswer, "ok"> & Partial<Pick<Failed, "message">>
  & { [Field in Exclude<keyof Status | keyof Connected, "ok">]?: unknown };
type Login = { site: string; email: string; token: string };

const NO_ANSWER: Answer = { ok: false, message: "The helper gave no answer." };
const UNREACHED: Answer = { ok: false, message: "Couldn't reach the helper; if a proxy is set, add 127.0.0.1 to NO_PROXY." };
const STATES: Record<string, string> = { works: "Connected.", rejected: "The login is rejected.", unchecked: "Couldn't check the login.", none: "No login." };

const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };

const isAnswer = (x: unknown): x is Answer => record(x) && typeof x.ok === "boolean" && shown(x.message);
/** Whether the cards of status's connections can be drawn; a login of another provider is never drawn. */
const isConnections = (x: unknown): x is Connection[] => Array.isArray(x) && x.every((c: unknown) => c !== null
  && (!record(c) || (c.provider !== "github" && c.provider !== "jira") || (typeof c.site === "string" && c.key !== undefined && [c.state, c.email, c.detail].every(shown))));
const isRendezvous = (x: unknown): x is Rendezvous => record(x) && typeof x.port === "number" && Number.isInteger(x.port) && x.port >= 1024 && x.port <= 65535
  && typeof x.ask === "string" && typeof x.proof === "string";

/** Runs the helper → the line it printed. What exec failed with is never shown: it isn't ours. */
async function helper(args: string[], timeout: number): Promise<Answer> {
  let path;
  try { path = await nodePath(); } catch (e) { return { ok: false, message: messageOf(e) }; }
  const r = await exec(path, [appHome() + "/mods/issues/helper/connections.mjs", ...args], { timeout }).catch((): null => null);
  const answer = parse(r?.stdout);
  return isAnswer(answer) ? answer : NO_ANSWER;
}

/**
 * Starts a helper that waits for the token on a port of its own, and posts it there once the
 * listener has shown the proof that only the helper's 0600 file holds. → the helper's answer.
 */
async function handOver(cx: AsyncContext, login: Login, closed: () => boolean) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  let done: Answer | null = null;
  const running = helper(["connect", "--rendezvous", id], 120000).then((answer) => (done = answer));
  const file = `${home()}/.local/share/herdr-factory/connect/${id}.json`;
  let meet: unknown = null;
  for (let i = 0; !meet && !done && !closed() && i < 200; i++) { // 10 s
    await cx.sleep(50);
    meet = parse(await readTextFile(file).catch((): null => null));
  }
  if (!isRendezvous(meet)) return done ?? UNREACHED;
  const { port, ask, proof } = meet;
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

/** What the page gets from the screen. */
type Deps = {
  keyboard: Keyboard;
  closed: () => boolean; // the screen is gone: an answer changes nothing
  showing: () => boolean; // the page is the one on screen
  dismiss: () => void; // a login terminal opened: the screen would cover it
};

/** What the page knows, does and draws. */
export class Connections {
  declare d: Deps;
  declare site: InputState;
  declare email: InputState;
  declare token: InputState;
  declare list: Connection[] | null;
  declare looking: boolean;
  declare again: boolean;
  declare connecting: boolean;
  declare removing: boolean;
  declare opening: boolean;
  declare checkError: string;
  declare connectNote: { ok: boolean; text: string } | null;
  declare removeNote: { key: string; text: string } | null;
  declare terminalError: string;

  constructor(d: Deps) {
    this.d = d;
    const input = (placeholder: string) => d.keyboard.input(placeholder, (cx) => this.connect(cx));
    this.site = input("https://acme.atlassian.net");
    this.email = input("you@example.com");
    this.token = input("API token");
    this.token.set_masked(true);
    this.list = null; // status's connections; null: not read yet
    this.looking = false; // a status call runs
    this.again = false; // something changed while it ran
    this.connecting = false;
    this.removing = false;
    this.opening = false; // a login terminal
    this.forget();
  }

  /** The page is shown. */
  shown(cx: Context) { this.check(cx); }

  /** Escape: empties the field that has the keyboard, and leaves it. → whether one had it. */
  escape(): boolean {
    const { keyboard } = this.d;
    return keyboard.reset(this.site) || keyboard.reset(this.email) || keyboard.reset(this.token);
  }

  forgetToken() { this.token.set_value(""); }

  /** The token and the notes belong to one visit of the page. */
  forget() {
    this.forgetToken();
    this.checkError = "";
    this.connectNote = null; // { ok, text }
    this.removeNote = null; // { key, text }
    this.terminalError = "";
  }

  /** Reads the logins, one call at a time. Not on the timer: each is tried at its provider. */
  check(cx: Context) {
    if (checking()) return;
    if (this.looking) { this.again = true; return; }
    this.looking = true;
    cx.spawn(async (cx) => {
      do {
        this.again = false;
        const r = await helper(["status"], 60000);
        if (this.d.closed()) return;
        if (this.again) continue; // this answer is from before the change
        const list = r.ok && isConnections(r.connections) ? r.connections : null;
        this.checkError = list ? "" : `Couldn't check the logins. ${r.message ?? NO_ANSWER.message}`;
        if (list) { this.list = list; this.prefill(); }
      } while (this.again);
      this.looking = false;
      cx.notify();
    });
    cx.notify();
  }

  /** A rejected Jira login: the form asks for its new token. */
  prefill() {
    const { site, email } = this, bad = this.list.find((c) => c.provider === "jira" && c.state === "rejected");
    if (!this.d.showing() || !bad || site.value() || email.value()) return;
    site.set_value(bad.site);
    email.set_value(bad.email ?? "");
  }

  connect(cx: Context) {
    if (this.connecting || checking()) return;
    const { site, email, token } = this;
    // Out of the field before anything waits: only this attempt holds the token.
    const login = { site: site.value(), email: email.value(), token: token.value() };
    token.set_value("");
    this.connecting = true;
    this.connectNote = null;
    cx.spawn(async (cx) => {
      const r = await handOver(cx, login, () => this.d.closed()).catch(() => NO_ANSWER);
      this.connecting = false;
      if (this.d.closed()) return;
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

  remove(key: string, cx: Context) {
    if (this.removing) return;
    this.removing = true;
    this.removeNote = null;
    cx.spawn(async (cx) => {
      const r = await helper(["remove", key], 60000);
      this.removing = false;
      if (this.d.closed()) return;
      if (r.ok) this.check(cx);
      else this.removeNote = { key, text: r.message || NO_ANSWER.message };
      cx.notify();
    });
  }

  /** Your own OAuth app asks for a client ID: a terminal on this computer does that. */
  terminal(provider: Connection["provider"], name: string, host: string | null, cx: Context) {
    if (this.opening) return;
    this.opening = true;
    this.terminalError = "";
    cx.spawn(async (cx) => {
      try {
        const argv = [await nodePath(), appHome() + "/mods/issues/helper/auth.mjs", "login", provider, ...(host ? ["--host", host] : []), "--pause"];
        if (!this.d.showing()) return;
        const here = spaces().find((s) => s.active);
        if (here && !here.machine) await run("tab.new", { name: "Connect " + name, folder: home(), argv });
        else await run("space.new", { name: "Connect " + name, folder: home(), machine: "", argv });
        this.d.dismiss(); // the screen would cover the terminal
      } catch (e) {
        this.terminalError = "Couldn't open a terminal: " + messageOf(e);
        cx.notify();
      } finally { this.opening = false; }
    });
  }

  form(t: Theme): NativeElement {
    const replaced = (this.list ?? []).filter((c) => c.provider === "jira" && c.source === "oauth").map((c) => c.site);
    const input = (name: "site" | "email" | "token", label: string) => h_flex().flex_none().gap(8).items_center()
      .child(div().w(80).flex_none().text_size(12).child(label))
      .child(field(t, `${name}-field`, this[name], this.d.keyboard.typing === this[name]));
    const note = this.connectNote;
    return v_flex().id("jira-form").flex_none().gap(8)
      .child(input("site", "Site"))
      .child(input("email", "Email"))
      .child(input("token", "API token"))
      .child(h_flex().flex_none().child(div().id("token-page").text_size(12).text_color(t.accent).cursor_pointer()
        .on_mouse_down("left", stop).on_click((_e, cx) => cx.open_url(TOKEN_PAGE)).child("Create an API token at Atlassian")))
      .when(!!replaced.length, (el) => el.child(line(t, `Connecting ${replaced.join(", ")} with a token replaces its OAuth login.`)))
      .child(h_flex().flex_none().child(button("connect", this.connecting ? "Connecting…" : "Connect", (_e, cx) => this.connect(cx), t, { primary: true })))
      .when(!!note, (el) => el.child((note.ok ? line(t, note.text, t.foreground) : failed(t, note.text)).id("connect-note")))
      .child(oauthButton(this, t, "oauth-jira", "jira", "Jira", null));
  }

  draw(t: Theme): NativeElement {
    const of = (provider: Connection["provider"]) => (this.list ?? []).filter((c) => c.provider === provider);
    const section = (title: string, provider: Connection["provider"]) => v_flex().flex_none().gap(8).child(heading(t, title).flex_none())
      .children(of(provider).map((c) => card(this, t, c)));
    return v_flex().id("connections").flex_1().min_h(0).gap(18).py(14).overflow_y_scrollbar()
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_color(t.muted).child("Logins are shared by all projects."))
        .child(button("check-again", this.looking ? "Checking…" : "Check again", (_e, cx) => this.check(cx), t)))
      .when(!!this.checkError, (el) => el.child(errorLine(t, this.checkError).id("check-error").flex_none()))
      .when(!!this.terminalError, (el) => el.child(errorLine(t, this.terminalError).flex_none()))
      .child(section("GitHub", "github")
        .when(!!this.list && !of("github").length, (el) => el
          .child(line(t, "No GitHub source is set up. Run `gh auth login` in a terminal, or:"))
          .child(oauthButton(this, t, "oauth-github", "github", "GitHub", null))))
      .child(section("Jira Cloud", "jira").child(this.form(t)));
  }
}

// ---------- drawing ----------

const line = (t: Theme, text: string, color?: Color) => quiet(t, text).flex_none().text_size(12).when(!!color, (el) => el.text_color(color));
const failed = (t: Theme, text: string) => errorLine(t, text).flex_none().text_size(12);

function source(c: Connection) {
  if (c.source === "env") return `From ${c.provider === "jira" ? "JIRA_API_TOKEN" : "GH_TOKEN, GITHUB_TOKEN or GH_ENTERPRISE_TOKEN"} in the environment.`;
  return { gh: "From gh (GitHub CLI).", config: "From tokenCommand or tokenEnv in connectors.json.", oauth: "OAuth login, stored by Herdr factory.", token: "API token, stored by Herdr factory." }[c.source] ?? null;
}

const oauthButton = (logins: Connections, t: Theme, id: string, provider: Connection["provider"], name: string, host: string | null) => h_flex().flex_none()
  .child(button(id, "Use your own OAuth app instead", (_e, cx) => logins.terminal(provider, name, host, cx), t));

function card(logins: Connections, t: Theme, c: Connection) {
  const bad = c.state === "rejected" || c.state === "unchecked";
  const gh = c.provider === "github" && (c.state === "none" || (c.state === "rejected" && (c.source === "gh" || c.source === "oauth")));
  const host = c.site === "https://github.com" ? "" : " --hostname " + quote(c.site.replace(/^https:\/\//, ""));
  const from = source(c);
  return v_flex().id(`login-${c.key}`).flex_none().gap(4).p(10).rounded(8).border(1).border_color(t.border)
    .child(h_flex().flex_none().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().child(c.site))
      .when(c.removable, (el) => el.child(button(`logout-${c.key}`, "Remove", (_e, cx) => logins.remove(c.key, cx), t))))
    .child(bad ? failed(t, STATES[c.state]) : line(t, c.state === "works" && c.account ? `Connected as ${c.account}.` : STATES[c.state] ?? c.state, t.foreground))
    .when(!!c.email, (el) => el.child(line(t, c.email)))
    .when(!!from, (el) => el.child(line(t, from)))
    .when(!!c.detail, (el) => el.child(line(t, c.detail)))
    .when(c.provider === "jira" && c.state === "rejected" && c.removable, (el) => el.child(line(t, "Enter a new token below.")))
    .when(gh, (el) => el
      .child(line(t, `Run \`gh auth login${host}\` in a terminal, then Check again.`))
      .child(oauthButton(logins, t, `oauth-${c.key}`, "github", "GitHub", c.site)))
    .when(logins.removeNote?.key === c.key, (el) => el.child(failed(t, logins.removeNote.text)));
}
