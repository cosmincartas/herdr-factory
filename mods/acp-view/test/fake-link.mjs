// Stands in for link.ts in the tests of the pane: each Link is kept in `fakeHost.links`, what the pane sends goes to
// `fakeHost.sent` as the bridge would read it, and what it runs to `fakeHost.scripts`. A test that has no such list
// doesn't record it.
export class Link {
  constructor(o) { this.o = o; this.state = "live"; globalThis.fakeHost.links.push(this); }
  start() { return this; }
  send(msg) { globalThis.fakeHost.sent?.push(JSON.stringify(msg)); return true; }
  script(...a) { globalThis.fakeHost.scripts?.push(a); return Promise.resolve({ code: 0, stdout: "[]" }); }
}
