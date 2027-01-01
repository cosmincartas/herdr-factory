// The dialog's controls: a press on one goes on to the dialog, which takes the keyboard from a port field.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byId, called, fakeCx, resetHost } from "../../../shared/testing/fakes.ts";

resetHost();
const { default: PortForwards } = await import("../main.ts");

test("Add, Stop and the machine choices let the press go on, and Add waits for a machine", () => {
  resetHost({ checking: () => true, quietSet: true });
  const cx = fakeCx(), view = new PortForwards();
  view.init({}, cx);
  Object.assign(view, { loading: false, machines: [], forwards: [{ address: "t1", machine: "jarvis", localPort: 1, remoteHost: "localhost", remotePort: 1 }] });
  const off = byId(view.render(cx), "pf-add");
  assert.deepEqual(called(off, "opacity"), [0.5]);
  assert.equal(called(off, "hover"), undefined);
  view.machines = [{ name: "jarvis", target: "j@jarvis" }];
  const tree = view.render(cx);
  for (const id of ["pf-add", "pf-stop-t1", "pf-machine-jarvis"]) {
    const el = byId(tree, id);
    assert.ok(called(el, "on_click"), id);
    assert.equal(called(el, "on_mouse_down"), undefined, id);
  }
});
