// Where custom connectors exist (the connectors spec, rule 131): only on a local or staging deployment, so the feature is absent in production by code and not by copy. The one place that is decided; every entry point asks it.
import { cryptoEnvironment, type Deployment, type SigningEnv } from "../../env.ts";

export function offersCustomConnectors(deployment: Deployment | undefined, signing: SigningEnv): boolean {
  const environment = cryptoEnvironment(deployment, signing);
  return environment === "local" || environment === "staging";
}
