// The Worker the Hub-app proofs run under the home's own configuration (../config.ts), in place of your Sylo's bundle: the edge's real sandbox
// (apps/edge/src/hub-apps/sandbox.ts, written beside it as sandbox.js by the test) over the home's `LOADER` binding, and a capability whose AI goes
// out the way the home's paid calls do, through the keeper. A test fixture: never built into a home.
import { DurableObject } from "cloudflare:workers";
import { workerLoaderSandbox } from "./sandbox.js";

// The home's configuration names this class; nothing here uses it.
export class Sylo extends DurableObject {}

// biome-ignore lint/style/noDefaultExport: a Worker's entrypoint is the default export of its module.
export default {
  async fetch(request, env) {
    const { person, app, tool, args } = await request.json();
    const sandbox = workerLoaderSandbox(env.LOADER, person);
    const api = {
      // The host's call shape (hub-apps/ai.ts `AppAiCall`): the instruction and the turns; `ask` has one turn, the input.
      ai: async ({ instruction, turns }) => {
        const input = turns.at(-1)?.content ?? "";
        const answer = await env.HOME_KEEPER.fetch("http://keeper/backend/v1/ai", { method: "POST", body: JSON.stringify({ instruction, input }) });
        return answer.text();
      },
    };
    try {
      const { text, report } = await sandbox.run(app, tool, args, api, new AbortController().signal);
      return Response.json({ ok: true, text, report });
    } catch (error) {
      return Response.json({ ok: false, reason: error?.reason ?? "other" });
    }
  },
};
