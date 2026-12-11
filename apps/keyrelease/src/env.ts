// What the key-release Worker is given: its environment, its generations' master secrets (key release spec, rules 1 to 3), the one it signs
// with, its service key and the backend's address. Every secret is the Worker's alone; none is ever bound to the edge Worker.
import type { PersonObject } from "./person.ts";

export type Deployment = "local" | "staging" | "production";

export interface KeyReleaseEnv {
  readonly PERSON: DurableObjectNamespace<PersonObject>;
  /** The environment: `local`, `staging` or `production`. */
  readonly SYLO_ENV?: string;
  /** The generation whose signing key signs every receipt (rule 6), as decimal text. */
  readonly SIGNING_GENERATION?: string;
  /** The backend's origin, a Worker secret, where the per-person object fetches chains and deposits. */
  readonly BACKEND_URL?: string;
  /** The Worker's service key for the backend, `<name>:<base64url of its 32-byte private key>` (backend API spec, rule 104). */
  readonly KEYRELEASE_SERVICE_KEY?: string;
}

/** An unknown or missing value is no deployment, and the Worker serves nothing. */
export function readDeployment(value: string | undefined): Deployment | undefined {
  return value === "local" || value === "staging" || value === "production" ? value : undefined;
}

const MASTER_SECRET = /^MASTER_SECRET_([1-9][0-9]{0,9})$/;
const BASE64URL_32 = /^[A-Za-z0-9_-]{43}$/;

/** The master secrets bound to the Worker, by generation: each `MASTER_SECRET_<n>` holding base64url of 32 bytes (rule 2). */
export function masterSecrets(env: object): Map<number, string> {
  const secrets = new Map<number, string>();
  for (const [name, value] of Object.entries(env)) {
    const [, generation] = name.match(MASTER_SECRET) ?? [];
    if (generation !== undefined && typeof value === "string" && BASE64URL_32.test(value)) {
      secrets.set(Number(generation), value);
    }
  }
  return secrets;
}

/** The generation the configuration names as signing, or undefined when it names none. */
export function signingGeneration(env: KeyReleaseEnv): number | undefined {
  const text = env.SIGNING_GENERATION ?? "";
  return /^[1-9][0-9]{0,9}$/.test(text) ? Number(text) : undefined;
}

/**
 * The jurisdiction every per-person object of a deployment lives in, and the only place that chooses it: production's is the United States,
 * staging's the European Union, and an unknown deployment (which the Worker serves nothing for) falls to the European Union. It is for good: the
 * same name is another object in another jurisdiction, with none of the first one's pins and budgets. Locally and in tests workerd has none.
 */
export function personJurisdiction(deployment: Deployment | undefined): "eu" | "us" | undefined {
  switch (deployment) {
    case "local":
      return undefined;
    case "production":
      return "us";
    default:
      return "eu";
  }
}

/** The namespace every per-person object lives in: its deployment's jurisdiction (`personJurisdiction`). */
export function personNamespace(env: KeyReleaseEnv): DurableObjectNamespace<PersonObject> {
  const jurisdiction = personJurisdiction(readDeployment(env.SYLO_ENV));
  return jurisdiction === undefined ? env.PERSON : env.PERSON.jurisdiction(jurisdiction);
}
