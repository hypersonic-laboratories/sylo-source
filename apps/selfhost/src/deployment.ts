// What the edge and the backend run as: a server of a person's own, the standalone deployment. The image runs no other.
import type { Deployment, Environment } from "./variables.ts";

/** The environment a standalone server signs as, for our tests with staging's builds of the apps; `production` when unset. */
const SIGNING = "STANDALONE_ENVIRONMENT";

export const deployment: Deployment = {
  name: "standalone",
  variables: [SIGNING],
  // A standalone edge takes only an https BACKEND_URL, and signs a request's method and target, not its host: the server's own origin, reached by
  // the BACKEND binding, so its outbound network stays public-only.
  backendUrl: (origin) => origin,
  outbound: ["public"],
  // The server proves itself with the identity key its first start makes, and its edge and backend are given the key's id.
  identity: true,
  // It lets in only the addresses the person lists, and answers any other as it does a listed one.
  allowlist: true,
  read(env: Environment, problems: string[]) {
    const signing = env[SIGNING] === "" ? undefined : env[SIGNING];
    if (signing !== undefined && signing !== "production" && signing !== "staging") {
      problems.push(`${SIGNING} is production (the default) or staging`);
    }
    const named = signing === "staging" || signing === "production" ? { [SIGNING]: signing } : {};
    return {
      edgeVariables: named,
      backendVariables: named,
      said: `standalone, signing as ${signing === "staging" ? "staging (for testing only)" : "production"}`,
      signIn: "by a code printed in this container's output (docker logs)",
    };
  },
};
