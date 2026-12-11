// A Worker of its own, beside the tests', that makes an instance of the crypto core at global scope, as a module-scope cache would, and
// another in its handler, and answers with what each did. workerd draws no randomness at global scope, and making an instance draws some.

import module from "../../dist/wasm/sylo_crypto.wasm";
import { SyloCrypto } from "../../ts/index.ts";

/** What making an instance did: made it, or threw, with the error and the cause the runtime gave. */
interface Attempt {
  readonly made: boolean;
  readonly error?: string;
  readonly cause?: string;
}

function attempt(): Attempt {
  try {
    SyloCrypto.instantiate(module, { environment: "staging" });
    return { made: true };
  } catch (error) {
    const reason = error instanceof Error ? error : new Error(String(error));
    return { made: false, error: `${reason.name}: ${reason.message}`, cause: reason.cause instanceof Error ? reason.cause.message : String(reason.cause) };
  }
}

const atGlobalScope = attempt();

// biome-ignore lint/style/noDefaultExport: a Worker's handlers are its module's default export.
export default {
  fetch(): Response {
    return Response.json({ atGlobalScope, inHandler: attempt() });
  },
};
