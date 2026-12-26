// The real helper as a process, with Atlassian and GitHub mapped to the test's server and its own
// keyring, config and folders (CONNECT_FAKE). Never imported by the helper.
import { join } from "node:path";
import { createStore } from "../helper/auth/store.mjs";
import { run } from "../helper/connections.mjs";
import { CONNECTORS } from "../helper/issues.mjs";

const { base, dir, secretTool, timeouts, noGh } = JSON.parse(process.env.CONNECT_FAKE);
const ours = /(^|\.)atlassian\.(net|com)$|^(api\.)?github\.com$/;
const mapped = (url, options) => {
  const u = new URL(url);
  if (u.protocol !== "https:" || !ours.test(u.hostname)) return Promise.reject(new TypeError("fetch failed"));
  return fetch(base + "/" + u.host + u.pathname + u.search, options);
};
// Without this, "no login" would ask the gh of whoever runs the tests.
const github = noGh ? { ...CONNECTORS.github, token: async () => { throw new Error("not connected: test"); } } : CONNECTORS.github;

process.exitCode = await run(process.argv.slice(2), {
  fetch: mapped, timeouts, connectors: { ...CONNECTORS, github },
  store: createStore({ dir: join(dir, "store"), secretTool }),
  config: join(dir, "connectors.json"), dir: join(dir, "connect"),
});
