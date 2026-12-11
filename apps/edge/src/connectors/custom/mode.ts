// Where custom connectors exist (the connectors spec, rule 131): only on a local or staging deployment, so the feature is absent in production by code and not by copy. The one place that is decided; every entry point asks it.
import { cryptoEnvironment, type Deployment } from "../../env.ts";

export interface CustomModeEnv {
  readonly deployment: Deployment | undefined;
  readonly homeEnvironment: string | undefined;
}

export function offersCustomConnectors(env: CustomModeEnv): boolean {
  const environment = cryptoEnvironment(env.deployment, env.homeEnvironment);
  return environment === "local" || environment === "staging";
}
