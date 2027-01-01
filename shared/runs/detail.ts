// One run's details, as Past runs and the Factory's Dashboard show them: state, stages, agents,
// approvals, changes, report, activity, Review or Answer, Go to its space, Open issue and Stop. The screen says how a
// terminal is opened and how to go to a space: both close it.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces } from "herdr";
import type { Context, NativeElement } from "gpui-kit";
import { record } from "./contract.ts";
import type { Answer, AnsweredReview, Run, RunDiff, RunEvent, RunReviews, RunStatus } from "./contract.ts";
import { agentsOf, condition, currentStage, duration, goTo, label, orchestratorOf, refOf, titleOf } from "./state.ts";
import type { Terminal } from "./state.ts";
import { command } from "./store.ts";
import { FullTexts, Stopper, mark, readRunFile, reviewButton, stageRow, stagesNow, stateBox, stateText } from "./ui.ts";
import { browse, button, errorLine, heading, markdown, quiet, stop } from "../ui/elements.ts";
import type { Theme } from "../ui/elements.ts";
import { isWeb, messageOf } from "../ui/text.ts";

const GOING: readonly RunStatus[] = ["running", "needs-you"];
export const goes = (r: Run): boolean => GOING.includes(r.status);

/** What `draw` shows of one run besides its list entry; `reports` to `histories` number its reads. */
type Extra = {
  id: string; diff: string | null | undefined; report: string; reportAt: number | null; reports: number; diffs: number; reported: number; diffed: number;
  history: AnsweredReview[] | null; historyError: string; version: number; histories: number;
};
type GoTo = NonNullable<ReturnType<typeof goTo>>;
type Said = AnsweredReview & { answer: Answer };

// Only what `draw` relies on; `text`, `file` and `claimed` are not in every answer. Whatever else a newer one adds, or writes as an
// answer's value, shows as it is.
const textual = (x: unknown) => x === undefined || x === null || typeof x === "string";
const isAnswer = (a: unknown) => record(a) && typeof a.delivered === "boolean" && typeof a.at === "number" && textual(a.text) && textual(a.file) && (a.claimed === undefined || typeof a.claimed === "boolean");
const isReview = (x: unknown) => record(x) && typeof x.id === "string" && typeof x.title === "string" && typeof x.rev === "number" && (x.answer === null || isAnswer(x.answer));
const isReviews = (x: unknown): x is RunReviews => record(x) && Array.isArray(x.reviews) && x.reviews.every(isReview);
const isDiff = (x: unknown): x is RunDiff => record(x) && (typeof x.diff === "string" || x.diff === null);

export class RunDetail {
  open: (terminal: string) => void; go: (command: GoTo) => void; stopper: Stopper; texts: FullTexts; extra: Extra | null;
  /** `open(terminal)` opens a terminal; `go(command)` runs what goTo gave. */
  constructor(open: (terminal: string) => void, go: (command: GoTo) => void) {
    this.open = open;
    this.go = go;
    this.stopper = new Stopper();
    this.texts = new FullTexts(); // an older run's list entry cuts its stages' texts
    this.extra = null; // the shown run's { id, diff, report, reportAt, history, historyError, and load's read numbers }
  }

  /** What the list leaves out, for the shown run only: its report, the size of its changes and its older reviews. */
  load(r: Run, cx: Context): void {
    this.texts.load(r, cx);
    if (this.extra?.id !== r.id) this.extra = { id: r.id, diff: undefined, report: "", reportAt: null, reports: 0, diffs: 0, reported: 0, diffed: 0, history: null, historyError: "", version: 0, histories: 0 };
    const x = this.extra;
    // Reads are numbered as they start: a slow one can end after a newer one, and is dropped then. One that
    // a later read is only on its way behind still shows, else updates faster than the read would show nothing.
    if (x.reportAt !== r.reportAt) {
      x.reportAt = r.reportAt;
      const n = ++x.reports;
      cx.spawn(async (cx) => {
        const report = r.reportAt ? await readRunFile(r, "report.md") : "";
        if (n <= x.reported) return;
        x.reported = n;
        x.report = report;
        cx.notify();
      });
    }
    // Not the listed reviews: an answer can come to one the list has already dropped.
    const version = r.reviewsVersion ?? 0; // 0: there is no history
    if (x.version !== version) {
      x.version = version;
      const n = ++x.histories;
      cx.spawn(async (cx) => {
        let history: AnsweredReview[] | null = null, error = "";
        try {
          const got = await command(["reviews", r.id]);
          if (!isReviews(got)) throw new Error("runs.mjs printed no reviews");
          history = got.reviews;
        } catch (e) { error = messageOf(e); }
        if (n !== x.histories) return;
        x.history = history;
        x.historyError = error;
        cx.notify();
      });
    }
    if (!r.gone && r.away === undefined) {
      const n = ++x.diffs;
      cx.spawn(async (cx) => {
        const diff = await command(["diff", r.id]).then((d) => (isDiff(d) ? d.diff : null), () => null);
        if (n <= x.diffed) return;
        x.diffed = n;
        x.diff = diff;
        cx.notify();
      });
    }
  }

  agent(t: Theme, x: Terminal, name: string): NativeElement {
    const status = x.state === "live" ? x.status ?? "starting" : "ended";
    return h_flex().id("agent-" + x.address).gap(8).items_center().px(10).py(6).rounded(6).bg(t.raised)
      .when(x.state === "live", (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Open its terminal")
        .on_mouse_down("left", stop).on_click(() => this.open(x.address)))
      .child(mark(t, status))
      .child(div().flex_none().child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(x.program?.name ?? ""))
      .child(div().flex_none().text_size(12).text_color(t.muted).child(status === "blocked" ? "needs you" : status));
  }

  draw(t: Theme, run: Run, all: Terminal[]): NativeElement {
    const r = this.texts.apply(run), now = Date.now(), c = condition(r, all, now), over = r.ended ?? (["failed", "stopped"].includes(c.kind) ? now : null);
    const lead = orchestratorOf(r, all), agents = agentsOf(r, all);
    const to = goTo(r, spaces()), { diff, report, history, historyError }: Partial<Extra> = (this.extra?.id === r.id ? this.extra : null) ?? {};
    // By hand: the app's engine ignores toLocaleTimeString's options, and a long time wraps.
    const two = (n: number) => String(n).padStart(2, "0");
    const time = (at: number) => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
    const date = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${time(at)}`; };
    // Never "approved" unless it was delivered.
    const said = (a: { delivered: boolean; answer?: string | null }) => (!a.delivered ? "not sure that the answer arrived" : a.answer === "approved" ? "approved" : "commented");
    const checked = (e: Extract<RunEvent, { type: "check" }>) => `check ${e.moved ? "doesn't count" : e.code === 0 && !e.signal ? "passed" : `failed (${e.signal ?? "exit " + e.code})`}: ${e.command}`;
    const answered = (e: Extract<RunEvent, { type: "answer" }>) => (e.delivered ? "answered" + (e.via === "terminal" ? " in the orchestrator's terminal" : "") : "not sure that the answer arrived");
    const excepted = (e: Extract<RunEvent, { type: "stage" }>) => (e.exception ? `, an exception on answer ${e.exception} “${e.answer}”` : "");
    const word = (e: RunEvent) => (e.type === "stage" ? `${e.stage} ${e.state}${excepted(e)}` : e.type === "check" ? checked(e) : e.type === "answer" ? answered(e) : e.type === "finish" ? e.state : e.type === "gate" ? `${e.gate} waits for approval` : e.type === "review" ? `${e.review} ${said(e)}` : e.type);
    // The list has a run's last reviews only, with short comments: those show until the history is read.
    // A claim isn't recorded and can go without an event: it shows from the list, never from the history read.
    const answers = (history ?? r.reviews ?? []).filter((x): x is Said => Boolean(x.answer && !x.answer.claimed)), review = reviewButton(t, r, c);
    const claimed = r.reviews?.find((x): x is Said => Boolean(x.answer?.claimed));
    const needs = c.kind === "needs", sign = mark(t, c.kind);
    if (claimed && !answers.some((x) => x.id === claimed.id)) answers.push(claimed);
    return v_flex().p(16).gap(16)
      .child(v_flex().gap(4)
        .child(div().text_size(20).font_semibold().child(titleOf(r)))
        .child(div().text_size(12).text_color(t.muted).child(`${refOf(r)} · ${r.runbookTitle}${r.machine ? ` · on ${r.machine}` : ""} · ${duration((r.ended ?? now) - r.created)}`)))
      .child(stateBox(h_flex().gap(10).items_center().px(12).py(9), t, needs)
        .child(needs ? sign.text_size(15) : sign)
        .child(div().flex_1().min_w(0).when(needs, (el) => el.text_size(15)).when(c.kind === "stopped", (el) => el.text_color(t.muted)).child(stateText(c)))
        .when(!!review, (el) => el.child(review!))
        .when(!review && !!c.terminal, (el) => el.child(button("answer", "Answer", () => this.open(c.terminal!), t, { primary: true }))))
      .when(answers.length > 0 || !!historyError, (el) => el.child(v_flex().gap(7).child(heading(t, "Approvals"))
        .when(!!historyError, (x) => x.child(errorLine(t, `Couldn't read all of them: ${historyError}`).id("history-error").text_size(12)))
        .children(answers.map((x) => v_flex().id("approval-" + x.id).gap(2).text_size(13)
          .child(div().child(`${x.title}, revision ${x.rev}: ${said(x.answer)}`))
          .child(div().text_size(12).text_color(t.muted).child(date(x.answer.at) + (x.answer.via === "terminal" ? " in the orchestrator's terminal" : "")))
          .when(x.answer.answer === "comment", (y) => y.child(quiet(t, x.answer.text ?? "")))
          .when(x.answer.answer === "comment" && (x.answer.text?.length ?? 0) >= 500 && !!x.answer.file, (y) => y.child(div().text_size(12).text_color(t.muted).child(`All of it: ${r.dir}/${x.answer.file}`)))))))
      .child(v_flex().gap(7).child(heading(t, "Stages")).children(stagesNow(r, c.kind).map((s) => stageRow(t, r, s, over, s.id === currentStage(r)?.id ? c.text : null))))
      .when(!!lead || agents.length > 0, (el) => el.child(v_flex().gap(5).child(heading(t, "Agents"))
        .when(!!lead, (x) => x.child(this.agent(t, lead!, "orchestrator")))
        .children(agents.map((x) => this.agent(t, x, label(x))))))
      .child(v_flex().gap(3).child(heading(t, "Changes"))
        .child(div().text_size(12).child(r.branch))
        .when(!!r.startedFrom, (el) => el.child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`Started from ${r.startedFrom}`)))
        .child(!r.gone && diff === null ? errorLine(t, "Couldn't count the changes").text_size(12)
          : div().text_size(12).text_color(t.muted).child(r.gone ? "The worktree is gone" : diff ?? (r.away === undefined ? "Counting…" : "Not known now"))))
      .child(h_flex().flex_wrap().gap(8)
        .when(!!to, (el) => el.child(button("go", "Go to its space", () => this.go(to!), t)))
        .when(isWeb(r.issue?.url), (el) => el.child(button("issue", "Open issue", () => browse(r.issue?.url), t)))
        .when(goes(r) && c.kind !== "away", (el) => el.child(this.stopper.button(r, t))))
      .when(!!report, (el) => el.child(v_flex().gap(6).child(heading(t, "Report")).child(markdown("report-" + r.id, report!))))
      .child(v_flex().gap(4).child(heading(t, "Activity"))
        .children(r.events.slice().reverse().map((e, i) => h_flex().id("event-" + i).gap(8).items_start().text_size(12)
          .child(div().flex_none().w(44).text_color(t.muted).child(time(e.at)))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(word(e) + (e.text ? ": " + e.text : "")))))
        .when(!r.events.length, (el) => el.child(div().text_size(12).text_color(t.muted).child(r.short ? "Not listed for an older run that is still going" : "Nothing reported yet"))));
  }
}
