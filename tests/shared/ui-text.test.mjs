// node --test tests/shared/ui-text.test.mjs   shared/ui/text.ts: how the mods write ages, numbers, errors and paths.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ago, baseOf, clamp, dirOf, elapsed, firstLine, folderName, hasWords, isWeb, messageOf, oneLine, outputOf, plural, quote, tokens } from "../../shared/ui/text.ts";

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;

test("ago: just now under a minute, then minutes, hours and days", () => {
  const at = (age) => ago(0, { now: age });
  assert.deepEqual([-5e3, 0, 59e3, MIN, 2 * MIN, HOUR, DAY, 45 * DAY].map(at),
    ["just now", "just now", "just now", "1 min ago", "2 min ago", "1 h ago", "1 d ago", "45 d ago"]);
  assert.equal(ago(Date.now() - 2 * HOUR), "2 h ago");
});

test("ago: the day itself from the age that dateAfter gives", () => {
  const then = Date.UTC(2026, 0, 15, 12), dateAfter = 30 * DAY;
  assert.equal(ago(then, { now: then + 29 * DAY, dateAfter }), "29 d ago");
  assert.equal(ago(then, { now: then + 30 * DAY, dateAfter }), "2026-01-15");
});

test("elapsed: seconds, then minutes and hours with two digits", () => {
  assert.deepEqual([0, 400, 500, 48e3, 59.6e3, 65e3, 119.7e3, HOUR + 3 * MIN].map((ms) => elapsed(ms)),
    ["<1s", "<1s", "1s", "48s", "1m 00s", "1m 05s", "2m 00s", "1h 03m"]);
});

test("elapsed, fine: milliseconds and tenths under a minute, and no 60 s after a minute", () => {
  assert.deepEqual([0, 500, 1500, 59.5e3, 65e3, 119.7e3, 3599.7e3, 51 * HOUR].map((ms) => elapsed(ms, { fine: true })),
    ["0ms", "500ms", "1.5s", "59.5s", "1m 05s", "2m 00s", "1h 00m", "51h 00m"]);
});

test("elapsed: a time that isn't known is a dash", () => {
  assert.deepEqual([null, undefined, NaN, Infinity].map((ms) => elapsed(ms)), ["–", "–", "–", "–"]);
});

test("tokens: whole thousands, or one decimal when exact", () => {
  const n = [999, 1000, 1500, 12345, 1e6, 1.5e6];
  assert.deepEqual(n.map((x) => tokens(x)), ["999", "1k", "2k", "12k", "1M", "1.5M"]);
  assert.deepEqual(n.map((x) => tokens(x, { exact: true })), ["999", "1.0K", "1.5K", "12.3K", "1.0M", "1.5M"]);
  assert.equal(tokens(undefined), "0");
});

test("plural", () => {
  assert.deepEqual([0, 1, 2].map((n) => plural(n, "file")), ["0 files", "1 file", "2 files"]);
  assert.deepEqual([1, 3].map((n) => plural(n, "search", "searches")), ["1 search", "3 searches"]);
  assert.equal(plural(1234, "result", undefined, "1,234"), "1,234 results");
});

test("messageOf: an Error's message, anything else written out", () => {
  assert.deepEqual([new Error("boom"), "boom", { message: "m" }, 42].map(messageOf), ["boom", "boom", "m", "42"]);
});

test("messageOf named: an Error with its name, and still never undefined or null", () => {
  const thrown = [new Error("boom"), new TypeError("bad"), "Error: boom", undefined, null, Object.create(null)];
  assert.deepEqual(thrown.map((e) => messageOf(e, { named: true })), ["Error: boom", "TypeError: bad", "Error: boom", "failed", "failed", "failed"]);
});

test("messageOf never throws and never says undefined or null", () => {
  const odd = [undefined, null, "undefined", "null", { message: "undefined" }, Object.create(null), { get message() { throw new Error("no"); } }];
  assert.deepEqual(odd.map(messageOf), odd.map(() => "failed"));
});

test("outputOf: stderr, else stdout, else the fallback; max cuts what the command said", () => {
  assert.equal(outputOf({ stderr: " bad \n", stdout: "out" }), "bad");
  assert.equal(outputOf({ stderr: "  ", stdout: "out\n" }), "out");
  assert.equal(outputOf({ stderr: "", stdout: "" }, { fallback: "exit 1", max: 2 }), "exit 1");
  assert.equal(outputOf(null), "");
  assert.equal(outputOf({ stderr: "x".repeat(400) }, { max: 300 }).length, 300);
  assert.equal(outputOf({ stderr: "x".repeat(400) }).length, 400);
});

test("quote: sh reads every word back as it was", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quote-")); // with a file that an unquoted glob would find
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a"), "");
  const words = ["plain", "", "a b", "it's", "'", "''", 'say "x"', "one\ntwo", "\tend\n", "$HOME", "${x}", "$(id)", "`id`", "a\\b", "\\",
    "~", "~/x", "-n", "-", "--", "*", "?", "[a]", "a{1,2}", "a;b|c&d", "<in>", "#no", "!x", "é ✓", "a=b", "git.acme.com:8443"];
  for (const word of words) {
    const r = spawnSync("sh", ["-c", "printf %s " + quote(word)], { cwd: dir, encoding: "utf8" });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, word, ""], JSON.stringify(word));
  }
});

test("quote leaves a plain word bare", () => {
  assert.deepEqual(["claude", "--model=opus", "git.acme.com"].map(quote), ["claude", "--model=opus", "git.acme.com"]);
});

test("folderName: the last name, also of a Windows path or one that ends in a slash", () => {
  assert.deepEqual(["/w/app", "/w/app/", "C:\\w\\app\\", "app", "/"].map(folderName), ["app", "app", "app", "app", "/"]);
});

test("baseOf and dirOf: a path in two", () => {
  const paths = ["/w/a.md", "/top.js", "name", "src/a.js"];
  assert.deepEqual(paths.map(baseOf), ["a.md", "top.js", "name", "a.js"]);
  assert.deepEqual(paths.map(dirOf), ["/w", "/", "", "src"]);
});

test("clamp: from 0 to max, and 0 for an empty list's last index", () => {
  assert.deepEqual([clamp(-1, 3), clamp(2, 3), clamp(9, 3), clamp(2, -1)], [0, 2, 3, 0]);
});

test("oneLine and firstLine", () => {
  assert.equal(oneLine("  a\n\t b  "), "a b");
  assert.deepEqual(["\n  first \nsecond", "", null, undefined].map(firstLine), ["first ", "", "", ""]);
});

test("hasWords: every word, anywhere, in any case", () => {
  assert.equal(hasWords("Checkout FAILS on pay", "  pay check "), true);
  assert.equal(hasWords("Checkout fails", "check pay"), false);
  assert.equal(hasWords("anything", ""), true);
});

test("isWeb: http and https only", () => {
  assert.deepEqual(["http://a", "HTTPS://a", "file:///etc", "javascript:x", "httpx://a", "//a", "", null, undefined].map(isWeb),
    [true, true, false, false, false, false, false, false, false]);
});
