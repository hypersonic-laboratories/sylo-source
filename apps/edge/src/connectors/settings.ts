// What connecting an account needs from the edge's configuration (connectors spec, rules 2, 17, 18 and 47): the callback the providers send the
// browser to, the two fixed return addresses it goes on to, each provider's client, and the backend each connector's new connections use.
// Never taken from a request.

import type { GenericAuth } from "@sylo/connectors/catalogue-entry";
import { clientSettingCandidates, type ProviderDefinition } from "@sylo/connectors/definition";
import {
  type Backend,
  backendSettingName,
  backendsOf,
  type ChosenBackend,
  type ConnectorEntry,
  chooseBackend,
  composioAuthSettingName,
  composioScopesSettingName,
} from "@sylo/connectors/entry";
import type { ClientCredentials } from "@sylo/connectors/oauth";
import { scopesHold } from "@sylo/connectors/scopes";
import { RETURN_SCHEME } from "@sylo/protocol/client/frames";
import { type PermissionLevel, permissionLevels } from "@sylo/protocol/connectors/record";

const AUTH_CONFIG = /^[A-Za-z0-9_-]{1,64}$/;

/** The sign-in kinds of the catalogue this deployment connects, and the ids switched off (connectors rule 137). Nothing of a person's. */
export interface CatalogueOffer {
  readonly access: readonly GenericAuth[];
  readonly off: readonly string[];
}

/** The most ids `COMPOSIO_CATALOGUE_OFF` names. */
const MAX_OFF = 64;
const OFF_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** The kinds this build can connect: `key` waits for the pasted-key slice. */
const CONNECTABLE: readonly GenericAuth[] = Object.freeze(["managed", "open"] as const);

/** What new connections of a connector are offered here (client protocol, rule 783): through which backend, at which levels. */
export interface Offer {
  readonly backend: Backend;
  readonly levels: readonly PermissionLevel[];
}

/** Where the browser comes back to: the web app, or the native apps through a scheme of their own (client protocol, rule 105). */
export type ReturnKind = "web" | "native";

/**
 * The edge's settings for connecting accounts, all plain vars but a confidential client's secret: `CONNECT_CALLBACK_URL` (this edge's
 * `/oauth/callback`, each provider client's only redirect URI), `CONNECT_RETURN_WEB` and `CONNECT_RETURN_NATIVE`, per provider `<ID>_CLIENT_ID`
 * with, for a confidential client, the Worker secret `<ID>_CLIENT_SECRET`, per connector `CONNECTOR_<ID>`, the backend of new connections,
 * and for one through Composio `COMPOSIO_AUTH_<ID>_<LEVEL>`, the auth config each level is made with.
 */
export interface ConnectSettingsEnv {
  readonly CONNECT_CALLBACK_URL?: string;
  readonly CONNECT_RETURN_WEB?: string;
  readonly CONNECT_RETURN_NATIVE?: string;
  /** The schemes of the deployment's other phone builds, comma-separated, which a native return may be in beside `CONNECT_RETURN_NATIVE`'s own. */
  readonly CONNECT_RETURN_SCHEMES?: string;
}

export class ConnectSettings {
  readonly #env: object;
  readonly #secretsAtGateway: boolean;

  /**
   * `secrets: "gateway"` where your Sylo lives on the person's computer: no secret of ours is there, so a confidential client is its id alone,
   * and its exchanges, renewals and revocations go to the relay's gateway, which adds the secret (connectors spec, rules 106 and 109).
   */
  constructor(env: object, options: { readonly secrets?: "here" | "gateway" } = {}) {
    this.#env = env;
    this.#secretsAtGateway = options.secrets === "gateway";
  }

  /** This edge's callback, or undefined where none is set: nothing can be connected there. */
  get callback(): string | undefined {
    const value = this.#read("CONNECT_CALLBACK_URL");
    return value !== undefined && /^https?:\/\/[^/?#]+\/oauth\/callback$/.test(value) ? value : undefined;
  }

  /**
   * The return address of `kind`, or undefined where none is set: the deployment's own, fixed. A native return a flow named a scheme for
   * (rule 18) is that address in the scheme, only where `CONNECT_RETURN_SCHEMES` lists it; any other scheme changes nothing.
   */
  returnAddress(kind: ReturnKind, scheme?: string): string | undefined {
    const value = this.#read(kind === "web" ? "CONNECT_RETURN_WEB" : "CONNECT_RETURN_NATIVE");
    if (value === undefined || !URL.canParse(value) || value.includes("?") || value.includes("#")) {
      return undefined;
    }
    const own = value.slice(0, value.indexOf(":"));
    return kind === "native" && scheme !== undefined && scheme !== own && this.#schemes().includes(scheme) ? `${scheme}${value.slice(own.length)}` : value;
  }

  /** The other schemes a native return may be in: each one of the app's (`RETURN_SCHEME`), so never a browser's or another app's. */
  #schemes(): readonly string[] {
    return (this.#read("CONNECT_RETURN_SCHEMES") ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => RETURN_SCHEME.test(entry));
  }

  /**
   * The provider's client here: its id, and a confidential client's secret, which it can't go without. Its family's settings first and its own
   * after (rule 97); a client whose id or secret is missing falls through to the next, never mixes the two. Undefined when not configured.
   */
  client(definition: ProviderDefinition): ClientCredentials | undefined {
    for (const names of clientSettingCandidates(definition)) {
      const clientId = this.#read(names.clientId);
      const clientSecret = this.#read(names.clientSecret);
      if (clientId !== undefined && this.#secretsAtGateway) {
        return { clientId };
      }
      if (clientId === undefined || (definition.client === "confidential" && clientSecret === undefined)) {
        continue;
      }
      return definition.client === "confidential" && clientSecret !== undefined ? { clientId, clientSecret } : { clientId };
    }
    return undefined;
  }

  /**
   * What of the Composio catalogue connects here (rule 137), from the plain vars `COMPOSIO_CATALOGUE` (the sign-in kinds, comma-separated: `managed`, `open`; unset
   * or anything else is none) and `COMPOSIO_CATALOGUE_OFF` (up to 64 ids switched off). The one place that reads them: production leaves the first unset.
   */
  get catalogue(): CatalogueOffer {
    const kinds = (this.#read("COMPOSIO_CATALOGUE") ?? "")
      .split(",")
      .map((word) => word.trim())
      .filter((word): word is GenericAuth => (CONNECTABLE as readonly string[]).includes(word));
    const off = (this.#read("COMPOSIO_CATALOGUE_OFF") ?? "")
      .split(",")
      .map((word) => word.trim())
      .filter((word) => OFF_ID.test(word))
      .slice(0, MAX_OFF);
    return { access: [...new Set(kinds)], off };
  }

  /** Whether a new connection of the generic `entry` may be made here: its sign-in kind is connected and its id is not switched off. */
  catalogueOffers(entry: ConnectorEntry): boolean {
    const auth = entry.composio?.auth;
    const { access, off } = this.catalogue;
    return entry.generic === true && (auth === "managed" || auth === "open") && access.includes(auth) && !off.includes(entry.id);
  }

  /**
   * The backend new connections of `entry` use here (rule 47), from the plain var `CONNECTOR_<ID>`: unset, our own client where the entry has
   * one; a backend's exact name, that backend where the entry has it; anything else, none. Existing connections keep their record's.
   */
  backend(entry: ConnectorEntry): ChosenBackend {
    if (entry.generic === true) {
      return "composio";
    }
    const value: unknown = Reflect.get(this.#env, backendSettingName(entry.id));
    return chooseBackend(backendsOf(entry), typeof value === "string" ? value : undefined);
  }

  /**
   * The auth config new Composio connections of `entry` at `level` are made with here (connectors spec, rule 71), from the plain var
   * `COMPOSIO_AUTH_<ID>_<LEVEL>`: none for a level its binding doesn't offer, or where the var isn't an id, or, for a connector whose levels' scopes are held to
   * a table (`ENFORCED`), where the var `COMPOSIO_SCOPES_<ID>_<LEVEL>` is not the fingerprint of that level's scopes: the config is then one that asks the provider for
   * more than the level says, and the level is not offered.
   */
  composioAuth(entry: ConnectorEntry, level: PermissionLevel): string | undefined {
    if (entry.composio === undefined || !entry.composio.levels.includes(level)) {
      return undefined;
    }
    if (!scopesHold(entry.id, level, this.#read(composioScopesSettingName(entry.id, level)))) {
      return undefined;
    }
    const value = this.#read(composioAuthSettingName(entry.id, level));
    return value !== undefined && AUTH_CONFIG.test(value) ? value : undefined;
  }

  /**
   * What new connections of `entry` are offered here (client protocol, rule 783), or none: the backend chosen for them, with what it needs set
   * (the callback, a return address, and our own client, or Composio's key and an auth config), and the levels that can be had.
   */
  offer(entry: ConnectorEntry, composio: boolean): Offer | undefined {
    const backend = this.backend(entry);
    if (this.callback === undefined || (this.returnAddress("web") === undefined && this.returnAddress("native") === undefined)) {
      return undefined;
    }
    if (entry.generic === true) {
      return composio && this.catalogueOffers(entry) ? { backend: "composio", levels: entry.composio?.levels ?? [] } : undefined;
    }
    if (backend === "native" && entry.native !== undefined && this.client(entry.native) !== undefined) {
      const { scopes } = entry.native;
      return { backend, levels: permissionLevels.filter((level) => scopes[level] !== undefined) };
    }
    const levels = permissionLevels.filter((level) => this.composioAuth(entry, level) !== undefined);
    return backend === "composio" && composio && levels.length > 0 ? { backend, levels } : undefined;
  }

  /** Whether `definition` can be connected here, to come back to `kind`. */
  offers(definition: ProviderDefinition, kind: ReturnKind): boolean {
    return this.callback !== undefined && this.returnAddress(kind) !== undefined && this.client(definition) !== undefined;
  }

  #read(name: string): string | undefined {
    const value: unknown = Reflect.get(this.#env, name);
    return typeof value === "string" && value !== "" ? value : undefined;
  }
}

/** Where the callback sends the browser on (rule 18): the return address, with the flow's `connect` id as its query. */
export function returnLocation(address: string, connectId: string): string {
  const url = new URL(address);
  url.searchParams.set("connect", connectId);
  return url.href;
}
