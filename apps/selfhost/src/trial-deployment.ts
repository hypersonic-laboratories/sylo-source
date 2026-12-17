// The model trials' own variant of deployment.ts, never in the image: trials.ts builds an image of its own from the one under trial with this
// file in deployment.ts's place. The edge and the backend run as `local`, which takes the dev users' keys, so the trials sign them in by script.
import { PORTS } from "./layout.ts";
import type { Deployment, Environment } from "./variables.ts";

/** The dev users' public keys, as the backend's DEV_SIGN_IN_KEYS takes them (`pnpm --filter @sylo/chat dev-key --env local <user>`). */
const DEV_SIGN_IN = "SYLO_TEST_DEV_SIGN_IN_KEYS";

export const deployment: Deployment = {
  name: "local",
  variables: [DEV_SIGN_IN],
  // A local edge fetches the backend's loopback port with its global fetch, which its outbound network must then allow.
  backendUrl: () => `http://127.0.0.1:${PORTS.backend}`,
  outbound: ["public", "127.0.0.1/32"],
  // A local edge and backend have no server identity: a trial's own build makes and gives none.
  identity: false,
  allowlist: false,
  read(env: Environment, problems: string[]) {
    const keys = env[DEV_SIGN_IN]?.trim() || undefined;
    if (keys !== undefined && !keys.startsWith("{")) {
      problems.push(`${DEV_SIGN_IN} is the JSON object of dev users' public keys that the backend's DEV_SIGN_IN_KEYS takes`);
    }
    if (env.STANDALONE_ENVIRONMENT !== undefined) {
      problems.push("STANDALONE_ENVIRONMENT is only for a standalone server");
    }
    return {
      edgeVariables: {},
      // A local backend takes no allowlist: the dev users' keys are its way in.
      backendVariables: { ALLOWED_EMAILS: undefined, ...(keys === undefined ? {} : { DEV_SIGN_IN_KEYS: keys }) },
      said: "local (a trial's own build)",
      signIn: keys === undefined ? "no way in: the local deployment prints no codes" : "by the dev users' keys given for this trial",
    };
  },
};
