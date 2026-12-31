// The cx of fakes.ts with time that a test moves: sleeps and timers fall due in advance(), and a task's error is kept.
// Never await every task: a mod's loop over Herdr's commands does not end.
import { fakeCx } from "./fakes.ts";

type Due = { at: number; every: number; run: () => void };

export function clockCx() {
  const due: Due[] = [], failed: unknown[] = [];
  const add = (ms: number, every: number, run: () => void) => {
    const entry = { at: cx.now + ms, every, run };
    due.push(entry);
    return { cancel() { const i = due.indexOf(entry); if (i >= 0) due.splice(i, 1); } };
  };
  const cx = Object.assign(fakeCx(), {
    now: 0,
    sleep: (ms = 0) => new Promise<void>((done) => { add(Math.max(0, ms), 0, () => done()); }),
    spawn: (body: (cx: any) => unknown) => { Promise.resolve().then(() => body(cx)).catch((e) => { failed.push(e); }); },
    timer: {
      after: (ms: number, f: (cx: any) => unknown) => add(Math.max(0, ms), 0, () => f(cx)),
      every: (ms: number, f: (cx: any) => unknown) => add(Math.max(1, ms), Math.max(1, ms), () => f(cx)),
    },
    /** Moves time by `ms`: what falls due runs in the order of its time, each at its own time. */
    advance(ms = 0) {
      const until = cx.now + Math.max(0, ms);
      for (;;) {
        let next: Due | undefined;
        for (const d of due) if (d.at <= until && (!next || d.at < next.at)) next = d;
        if (!next) break;
        cx.now = next.at;
        if (next.every) next.at += next.every;
        else due.splice(due.indexOf(next), 1);
        next.run();
      }
      cx.now = until;
    },
    /** What the tasks of spawn threw, for a test that expects nothing. */
    errors: () => failed,
  });
  return cx;
}
