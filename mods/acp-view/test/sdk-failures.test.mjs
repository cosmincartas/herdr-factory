// node --test mods/acp-view/test/sdk-failures.test.mjs
// The texts the person reads when Claude Code fails. The messages are the ones measured on the real SDK (the fields that
// tell the causes apart), the texts those of the design.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apiFailure, died, isApiError } from "../bridge/sdk-failures.mjs";

const failed = (result, more = {}) => ({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: null, result, ...more });

test("each cause has one text that says what happened and what to do", () => {
  const cases = [
    ["authentication_failed", failed("Not logged in · Please run /login", { api_error: "no_credential" }),
      "Claude Code is not logged in. Run claude in a terminal and log in with /login, then send your message again."],
    ["authentication_failed", failed("Failed to authenticate. API Error: 401 OAuth token has expired.", { api_error_status: 401 }),
      "Claude Code's login was refused or has expired. Run claude in a terminal and log in again with /login, then send your message again. (Failed to authenticate. API Error: 401 OAuth token has expired.)"],
    ["oauth_org_not_allowed", failed("Claude Code can't use your Claude subscription", { api_error_status: 403 }),
      "Claude Code can't use your Claude subscription. Check your plan, or log in with another account (/login in a terminal), then send your message again."],
    ["rate_limit", failed("You've hit your 5-hour limit · resets 3:26pm (Europe/Bucharest)", { api_error_status: 429, api_error: "usage_limit_reached" }),
      "Usage limit reached: You've hit your 5-hour limit · resets 3:26pm (Europe/Bucharest). Send your message again after that, or switch the account or the model."],
    ["server_error", failed("API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)", { api_error: "connection_failed" }),
      "Claude Code could not reach Anthropic (Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)). Check the network, then send your message again."],
    ["server_error", failed("API Error: 529 Overloaded.", { api_error_status: 529 }),
      "Claude is overloaded right now. Nothing is lost: send your message again in a little while."],
    ["rate_limit", failed("API Error: Server is temporarily limiting requests (not your usage limit)", { api_error_status: 429 }),
      "Anthropic is limiting requests for the moment (this is not your usage limit). Send your message again in a little while."],
    ["billing_error", failed("Credit balance is too low", { api_error_status: 400 }),
      "The account has no credit left (Credit balance is too low). Add credit or log in with another account (/login in a terminal), then send your message again."],
    ["unknown", failed("API Error: 400 messages.0: something is wrong", { api_error_status: 400 }),
      "Claude Code reported an error: API Error: 400 messages.0: something is wrong"],
  ];
  for (const [word, result, text] of cases) assert.equal(apiFailure(result, word), text, word);
});

test("a failure that is no API error keeps its own words", () => {
  assert.equal(apiFailure(failed("Something local failed"), undefined), undefined);
});

test("only Claude Code's own message about a failed request is one", () => {
  const message = (more, model = "<synthetic>") => ({ type: "assistant", message: { model, content: [] }, ...more });
  assert.equal(isApiError(message({ error: "server_error", is_api_error_message: true })), true);
  assert.equal(isApiError(message({ error: "rate_limit" })), true);
  assert.equal(isApiError(message({})), false);
  assert.equal(isApiError(message({ error: "max_output_tokens" }, "claude-x")), false);
  assert.equal(isApiError({ type: "result", error: "x" }), false);
});

test("how claude ended is said when it is known", () => {
  const text = (how) => `Claude Code ended unexpectedly${how} in the middle of this turn. The conversation is saved: send a message to go on in it.`;
  assert.equal(died("Claude Code process terminated by signal SIGKILL"), text(" (signal SIGKILL)"));
  assert.equal(died("Claude Code process exited with code 1"), text(" (exit code 1)"));
  assert.equal(died("Claude Code process ended"), text(""));
});
