// The command catalogue as the Hub's build reads it: which actions exist, which of an app's namespace's actions say what they let your Sylo do.

import { ADDABLE, browserNamespaces, syloNamespaces } from "@sylo/cli/catalog";
import type { Environment } from "./keys.ts";

const ADDABLE_APPS = ADDABLE.map((each) => each.app);

export interface Action {
  readonly name: string;
  readonly gate: string;
  /** What the action lets your Sylo do, in words for the person (the commands spec, rule 170). Not every action carries one yet. */
  readonly says: string | undefined;
  /** The names of the flags the action takes, as its help lists them (`offset` included for a paged one). */
  readonly flags: readonly string[];
}

/** Each namespace of the catalogue and its actions, in the catalogue's order. */
export type Catalogue = ReadonlyMap<string, readonly Action[]>;

/** The members of a command's definition the Hub reads. */
interface Definition {
  readonly namespace: string;
  readonly action: string;
  readonly gate: string;
  readonly says?: unknown;
  readonly flags?: readonly { readonly name: string }[];
  readonly output?: { readonly paged?: boolean };
}

function actionOf(definition: Definition): Action {
  const flags = (definition.flags ?? []).map((flag) => flag.name);
  return {
    name: definition.action,
    gate: definition.gate,
    says: typeof definition.says === "string" ? definition.says : undefined,
    flags: definition.output?.paged === true ? [...flags, "offset"] : flags,
  };
}

/**
 * The catalogue of this repository's code: the namespaces every person has, the paired browser's, and those of the addable apps a page may be written
 * for (Remote's `remote`), which a person's Sylo has once the app is added: so a page for the app, and a skill that waits for it, can be written. Staging's also has
 * `music`, a lab capability that production refuses in code, so Music is listed only in staging's index.
 */
export function loadCatalogue(env?: Environment): Catalogue {
  const found = new Map<string, Action[]>();
  const namespaces = [
    ...syloNamespaces({ testActions: false, apps: ADDABLE_APPS, ...(env === "staging" ? { caps: new Set(["music" as const]) } : {}) }),
    ...browserNamespaces().map((each) => each.namespace),
  ];
  for (const namespace of namespaces) {
    for (const command of namespace.commands) {
      const definition = command.definition as Definition;
      const actions = found.get(definition.namespace) ?? [];
      if (!actions.some((each) => each.name === definition.action)) {
        actions.push(actionOf(definition));
      }
      found.set(definition.namespace, actions);
    }
  }
  return found;
}

/** `namespace action` names, as a skill's `uses` lists them. */
export function has(catalogue: Catalogue, command: string): boolean {
  const [namespace, action, ...rest] = command.split(" ");
  return rest.length === 0 && namespace !== undefined && action !== undefined && (catalogue.get(namespace)?.some((each) => each.name === action) ?? false);
}
