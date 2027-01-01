// What the person is told when Claude Code fails: one text for each cause, told apart by the fields measured on the
// real SDK. Pure.

import type { Frame, ResultFrame } from "./sdk-messages.ts";

/** A message Claude Code wrote itself about a failed request. Its result says the same, so only the result is shown. */
export const isApiError = (msg: Frame) => msg.type === "assistant" && !!(msg.is_api_error_message || (msg.error && msg.message?.model === "<synthetic>"));

const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : text + ".");

/**
 * The text of a failed result, or undefined when it is no failed request. `word`: the `error` of Claude Code's own
 * message about it.
 */
export function apiFailure(result: ResultFrame, word?: string) {
  const { api_error: cause, api_error_status: status } = result;
  if (!word && !cause) return undefined;
  const said = (result.result || word || cause!).trim();
  if (cause === "no_credential") return "Claude Code is not logged in. Run claude in a terminal and log in with /login, then send your message again.";
  if (cause === "usage_limit_reached") return `Usage limit reached: ${sentence(said)} Send your message again after that, or switch the account or the model.`;
  if (cause === "connection_failed") return `Claude Code could not reach Anthropic (${said.replace(/^API Error:\s*/, "")}). Check the network, then send your message again.`;
  if (status === 529) return "Claude is overloaded right now. Nothing is lost: send your message again in a little while.";
  switch (word) {
    case "authentication_failed":
      return `Claude Code's login was refused or has expired. Run claude in a terminal and log in again with /login, then send your message again. (${said})`;
    case "oauth_org_not_allowed":
      return `${sentence(said)} Check your plan, or log in with another account (/login in a terminal), then send your message again.`;
    case "rate_limit":
      return "Anthropic is limiting requests for the moment (this is not your usage limit). Send your message again in a little while.";
    case "billing_error":
      return `The account has no credit left (${said}). Add credit or log in with another account (/login in a terminal), then send your message again.`;
    default:
      return "Claude Code reported an error: " + said;
  }
}

/** True when a compaction's `compact_error` tells of a request that failed, and not of nothing to compact or a Stop. */
export const failedRequest = (error: string | null | undefined) =>
  !/aborted/i.test(error ?? "") && /API Error|authenticat|not logged in|usage limit|hit your .{0,30}limit|overloaded|connection/i.test(error ?? "");

/** Claude Code ended by itself. `message`: of the Error the SDK threw. `inTurn`: while a turn ran. */
export function died(message: string, inTurn = true) {
  const signal = /signal (SIG[A-Z0-9]+)/.exec(message)?.[1];
  const code = /exited with code (\d+)/.exec(message)?.[1];
  const how = signal ? ` (signal ${signal})` : code !== undefined ? ` (exit code ${code})` : "";
  return `Claude Code ended unexpectedly${how}${inTurn ? " in the middle of this turn" : ""}. The conversation is saved: send a message to go on in it.`;
}
