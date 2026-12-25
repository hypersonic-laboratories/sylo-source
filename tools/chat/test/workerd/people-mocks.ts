// What a test of the people harness puts in place of a module of the edge: the model behind both Sylos' turns. A test file names the module in a `vi.mock` of its own.
import type { StreamFn } from "../../../../packages/loop/src/agent-run.ts";

/** The model of both Sylos, set by a test. */
export const model: { streamFn: StreamFn | undefined } = { streamFn: undefined };

/** In place of `apps/edge/src/turn-host.ts`. */
export const turnModel = (): StreamFn | undefined => model.streamFn;
export const labelModel = (): undefined => undefined;
