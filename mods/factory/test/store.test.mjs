// Reading and writing projects.json, and what git says about a folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FILE, file, host, project, repo, world } from "./world.mjs";

const { Store } = await import("../data/store.ts");
const { add, rename } = await import("../logic/projects.ts");

const adding = (folder) => add({ repo: { key: folder + "/.git", folder, name: folder.split("/").pop(), remotes: [] }, github: [] });

test("store: no file is no projects, and the first change creates it", async () => {
  const w = world(), ran = [], exec = host.exec;
  host.exec = async (command, args) => (ran.push([command, ...args]), exec(command, args));
  const store = new Store();
  assert.equal(await store.read(), true);
  assert.deepEqual([store.projects, store.error], [[], ""]);
  await store.change(adding("/code/app"));
  assert.deepEqual(ran.map((r) => r[0]), ["mkdir", "ln", "rm"]);
  assert.deepEqual([...w.files.keys()], [FILE], "the temporary file is gone");
  assert.deepEqual(w.saved().map((p) => p.root), ["/code/app"]);
  assert.equal(await new Store().read(), true, "it survives a restart");
  assert.equal(await store.read(), false, "nothing changed");
});

test("store: an empty or blank file is broken and never written", async () => {
  for (const text of ["", " \n"]) {
    const w = world({ files: { [FILE]: text } }), store = new Store();
    await store.read();
    assert.match(store.error, /projects\.json can't be used/);
    assert.equal((await store.change(adding("/code/a"))).error, store.error);
    assert.deepEqual([w.writes, w.files.get(FILE)], [[], text]);
  }
});

test("store: a first write that stops halfway leaves no file, and says why", async () => {
  const w = world();
  host.writeTextFile = async (path, text) => { w.files.set(path, text.slice(0, 5)); throw new Error("disk full"); };
  assert.match((await new Store().change(adding("/code/a"))).error, /Couldn't save .*disk full/);
  assert.deepEqual([...w.files.keys()], []);
});

test("store: a file that appears during the first write is kept, and the change applied to it", async () => {
  const w = world(), write = host.writeTextFile;
  host.writeTextFile = async (...args) => { w.files.set(FILE, file(project("theirs"))); return write(...args); };
  assert.equal((await new Store().change(adding("/code/a"))).error, undefined);
  assert.deepEqual(w.saved().map((p) => p.name), ["theirs", "a"]);
  assert.deepEqual([...w.files.keys()], [FILE]);
});

test("store: a link that can't be made is an error, and the temporary file goes", async () => {
  for (const ln of [async () => ({ code: 1, stdout: "", stderr: "ln: not permitted\n" }), async () => { throw new Error("ln: not permitted"); }]) {
    const w = world(), exec = host.exec;
    host.exec = async (command, args) => (command === "ln" ? ln() : exec(command, args));
    const store = new Store();
    assert.match((await store.change(adding("/code/a"))).error, /Couldn't save .*not permitted/);
    assert.deepEqual([[...w.files.keys()], store.projects], [[], []]);
  }
});

test("store: changes started together are all written", async () => {
  const w = world({ files: { [FILE]: file(project("a")) } }), store = new Store();
  const done = await Promise.all([store.change(adding("/code/b")), store.change(adding("/code/c")), store.change(rename("a", "A"))]);
  assert.deepEqual(done.map((r) => r.error), [undefined, undefined, undefined]);
  assert.deepEqual(w.saved().map((p) => p.name), ["A", "b", "c"]);
});

test("store: a write of another window meanwhile is kept, with one retry", async () => {
  const w = world({ files: { [FILE]: file(project("a")) } }), store = new Store(), write = host.writeTextFile;
  let others = 1;
  host.writeTextFile = async (...args) => { if (others-- > 0) w.files.set(FILE, file(project("a"), project("theirs"))); return write(...args); };
  assert.equal((await store.change(rename("a", "A"))).error, undefined);
  assert.deepEqual(w.saved().map((p) => p.name), ["A", "theirs"]);
  others = 5;
  let n = 0;
  host.writeTextFile = async (...args) => { w.files.set(FILE, file(project("a", { name: "n" + ++n }))); return write(...args); };
  assert.match((await store.change(rename("a", "Z"))).error, /Couldn't save .*projects\.json: stale/);
  assert.equal(n, 2, "it gives up after the second try");
});

test("store: a write that fails says why", async () => {
  world();
  host.writeTextFile = async () => { throw new Error("read-only disk"); };
  assert.match((await new Store().change(adding("/code/a"))).error, /read-only disk/);
});

test("store: a broken file is named and never written", async () => {
  for (const text of ["{ nope", '{"version":2,"projects":[]}']) {
    const w = world({ files: { [FILE]: text } }), store = new Store();
    await store.read();
    assert.match(store.error, /~\/\.config\/herdr-factory\/projects\.json/);
    assert.equal((await store.change(adding("/code/a"))).error, store.error);
    assert.deepEqual([w.writes, w.files.get(FILE)], [[], text]);
  }
  world();
  host.readTextFile = async () => { throw new Error("too large"); };
  const store = new Store();
  await store.read();
  assert.match(store.error, /projects\.json can't be used: too large/);
  assert.match((await store.change(adding("/code/a"))).error, /Couldn't read/);
});

test("store: git tells a repository, a folder outside git, no folder and no git apart", async () => {
  const w = world({ folders: { "/code/app": repo("/code/app", { origin: "git@github.com:o/app" }), "/code/app/src": repo("/code/app"), "/plain": null } });
  const store = new Store();
  assert.deepEqual((await store.known("/code/app")).repo, { key: "/code/app/.git", folder: "/code/app", name: "app", remotes: [{ name: "origin", url: "git@github.com:o/app" }] });
  await store.known("/code/app/src");
  await store.known("/code/app");
  assert.deepEqual(w.ran.map((r) => r[0]), ["rev-parse", "remote", "rev-parse"], "each folder once, the remotes once per repository");
  assert.equal((await store.known("/plain")).problem, "plain");
  assert.equal((await store.known("/nowhere")).problem, "missing");
  host.exec = async () => { throw new Error("git: not found"); };
  const none = await store.look("/code/app");
  assert.equal(none.problem, "git");
  assert.match(none.why, /couldn't be run: git: not found/i);
});

test("store: an older look that fails late doesn't undo a newer one, or keep()", async () => {
  for (const newer of [(store) => store.look("/code/app"), (store) => store.keep({ key: "/code/app/.git", folder: "/code/app", name: "app", remotes: [] })]) {
    world({ folders: { "/code/app": repo("/code/app") } });
    const exec = host.exec;
    let fail;
    host.exec = () => new Promise((_done, no) => { fail = no; });
    const store = new Store(), old = store.look("/code/app");
    host.exec = exec;
    await newer(store);
    fail(new Error("timed out"));
    assert.equal((await old).problem, "git", "its caller still hears of it");
    assert.equal(store.keyOf("/code/app"), "/code/app/.git");
  }
});
