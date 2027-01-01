// What the readers of connectors/shared.ts make of answers that no API documents, and of names that are missing.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as github from "../helper/connectors/github.ts";
import * as jira from "../helper/connectors/jira.ts";
import { LOGIN, connection } from "../helper/auth/oauth.ts";

const GH = { id: "gh", provider: "github", limit: 10 };
const JI = { id: "j", provider: "jira", limit: 10, site: "https://acme.atlassian.net" };

test("an odd answer still makes the contract's types", () => {
  const i = github.toIssue(GH, { number: 1, title: 7, html_url: {}, body: ["x"], assignees: [{}], labels: [{ name: 2 }, {}] });
  assert.deepEqual([i.title, i.url, i.body, i.assignees, i.labels], ["7", null, "", [""], ["2", ""]]);
  const j = jira.toIssue(JI, { key: "AB-1", fields: { labels: "x", assignee: {}, status: { name: 3 } } });
  assert.deepEqual([j.status, j.labels, j.assignees, j.project], ["3", [], [""], "AB"]);
});

test("an answer that can't be read fails without saying what was in it", () => {
  for (const answer of [null, { labels: "SECRET" }, { assignees: { SECRET: 1 } }])
    assert.throws(() => github.toIssue(GH, answer), { message: "the answer can't be read" });
});

test("an OAuth error says its description, whatever it is, and only a text as its code is acted on", async (t) => {
  const answering = (...replies) => t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(replies.shift())));
  const expired = { provider: "github", host: "https://github.com", clientId: "I", refreshToken: "SECRET", expiresAt: 1 };
  const store = { load: async () => expired, lock: async (_key, f) => f() };
  answering({ error: "SECRET", error_description: ["denied"] });
  await assert.rejects(connection(store, "github:github.com"), { message: "denied" });
  // Not the text "authorization_pending": the wait for the browser ends.
  answering({ device_code: "d", interval: 0.001, expires_in: 1 }, { error: ["authorization_pending"] });
  await assert.rejects(LOGIN.github({ host: "https://github.com", clientId: "I" }, { say() {}, open() {} }), { message: "authorization_pending" });
});
