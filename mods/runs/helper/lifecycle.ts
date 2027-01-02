// The runs as the Factory starts and shows them: engine.ts with Herdr as its host.

import * as engine from "./engine.ts";
import type { Deps, Open, Wanted } from "./engine.ts";
import { herdr } from "./herdr.ts";
import { exec } from "./repos.ts";
import { paths } from "./state.ts";

export { checkWords, endStarted, handOptions, leadAlive, reap, shelled, slug, stop, viewer } from "./engine.ts";
export type { Wanted } from "./engine.ts";

type StartDeps = Omit<Parameters<typeof engine.start>[1], "host">;

/** What a start in a project would use. */
export const projectOptions = (wanted: Wanted, deps: Deps = {}) => engine.projectOptions(wanted, { ...deps, host: herdr(deps.at) });
/** Starts a run. */
export const start = (wanted: Wanted, deps: StartDeps = {}) => engine.start(wanted, { ...deps, host: herdr(deps.at) });
/** Starts a run's orchestrator and shows it. */
export const launch: Open = (run, argv, where) => engine.launch(run, argv, where, herdr());
/** Opens the orchestrator's terminal again. */
export const show = (id: string, where: { space?: string | null } = {}, at = paths(), run = exec) => engine.show(id, where, herdr(at, run), at, run);
