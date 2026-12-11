// A connection's permissions (docs/specs/connectors/v1.md, rules 85 to 92): the classes of action the person allows your Sylo through it, each
// on or off, kept sealed in its record; the classes its grant covers; the gate every call passes; and the checks of a change, where turning a
// class on needs an approval a device signed with a presence key over an action object that names the new set (`checkPermissionsAction`).
import { type ConnectionPermissions, type PermissionLevel, permissionLevels } from "@sylo/protocol/connectors/record";
import { levelAllows } from "./definition.ts";
import { type Backend, type ConnectorData, permissionsTool } from "./entry.ts";

/** The toolkit version a permissions change's action object names (rule 90): it calls no toolkit, so it names none. */
export const PERMISSIONS_ACTION_VERSION = "00000000_00";
/** The field of a permissions change's action object naming the version it replaces (rule 90). */
export const PERMISSIONS_FROM_FIELD = "from";

/** A connection's classes as rule 86 reads them: those on, and the version of that set, 0 for a record kept without permissions. */
export interface AllowedClasses {
  readonly allow: readonly PermissionLevel[];
  readonly version: number;
}

/** The classes a connector offers its connections through `backend` (rule 85), lowest first: its definition's levels, or its binding's. */
export function offeredClasses(entry: ConnectorData, backend: Backend): PermissionLevel[] {
  if (backend === "native") {
    const scopes = entry.native?.scopes;
    return scopes === undefined ? [] : permissionLevels.filter((level) => scopes[level] !== undefined);
  }
  const levels = entry.composio?.levels ?? [];
  return permissionLevels.filter((level) => levels.includes(level));
}

/**
 * The classes a connection allows (rule 86, operation `allowed_classes`): its permissions' classes the connector offers, or, for a record kept
 * without permissions, the offered classes at or below its level, as that level always meant.
 */
export function allowedClasses(offered: readonly PermissionLevel[], level: PermissionLevel, permissions: ConnectionPermissions | undefined): AllowedClasses {
  if (permissions === undefined) {
    return { allow: inOrder(offered.filter((each) => levelAllows(level, each))), version: 0 };
  }
  return { allow: inOrder(permissions.allow.filter((each) => offered.includes(each))), version: permissions.version };
}

/**
 * The classes a connection's grant covers (rule 87): the offered classes at or below its level, and for a Composio grant those whose level's
 * auth config is the one the grant was made with (`sameGrant`), as one auth config can serve several levels.
 */
export function coveredClasses(
  offered: readonly PermissionLevel[],
  level: PermissionLevel,
  sameGrant: (cls: PermissionLevel) => boolean = () => false,
): PermissionLevel[] {
  return inOrder(offered.filter((each) => levelAllows(level, each) || sameGrant(each)));
}

/** Whether a call of class `cls` may go through a connection (rule 88): allowed by its permissions, and covered by its grant. */
export function permits(allowed: AllowedClasses, covered: readonly PermissionLevel[], cls: PermissionLevel): boolean {
  return allowed.allow.includes(cls) && covered.includes(cls);
}

/** What a change of permissions is refused with (rule 89), in the order it checks. */
export const permissionsErrorCodes = ["not_offered", "stale", "grant_lacks", "approval_required"] as const;
export type PermissionsErrorCode = (typeof permissionsErrorCodes)[number];

export interface PermissionsChangeInput {
  readonly offered: readonly PermissionLevel[];
  readonly allowed: AllowedClasses;
  readonly covered: readonly PermissionLevel[];
  /** The classes the device wants on. */
  readonly wanted: readonly PermissionLevel[];
  /** The version the device read, which the change replaces. */
  readonly from: number;
  /** Whether an action object and its approval came with the change; rule 90 checks them. */
  readonly signed: boolean;
}

export type PermissionsChange =
  | {
      readonly ok: true;
      /** The classes it turns on that were off: a change with any needs the approval of rule 90. */
      readonly raised: readonly PermissionLevel[];
      /** The permissions to write, or undefined when the classes wanted are the ones on, and nothing is written. */
      readonly next: ConnectionPermissions | undefined;
    }
  | { readonly ok: false; readonly code: PermissionsErrorCode };

/**
 * Checks a change of a connection's permissions (rule 89, operation `change_permissions`): a class the connector doesn't offer, a version other
 * than the current one, a class turned on that the grant doesn't cover, or one turned on with no approval. Turning classes off needs none.
 */
export function changePermissions(input: PermissionsChangeInput): PermissionsChange {
  const wanted = inOrder(input.wanted);
  if (!wanted.every((each) => input.offered.includes(each))) {
    return { ok: false, code: "not_offered" };
  }
  if (input.from !== input.allowed.version) {
    return { ok: false, code: "stale" };
  }
  const raised = wanted.filter((each) => !input.allowed.allow.includes(each));
  if (!raised.every((each) => input.covered.includes(each))) {
    return { ok: false, code: "grant_lacks" };
  }
  if (raised.length > 0 && !input.signed) {
    return { ok: false, code: "approval_required" };
  }
  const same = wanted.length === input.allowed.allow.length && wanted.every((each) => input.allowed.allow.includes(each));
  return { ok: true, raised, next: same ? undefined : { allow: wanted, version: input.allowed.version + 1 } };
}

/** An action object's members as decoded, which `checkPermissionsAction` reads by name. */
export type ActionMembers = Readonly<Record<string, unknown>>;

export interface PermissionsActionInput {
  /** The connector the connection is of. */
  readonly connector: string;
  readonly connection: string;
  /** The change's `requestId`, which the object names as its `run`. */
  readonly request: string;
  readonly offered: readonly PermissionLevel[];
  readonly wanted: readonly PermissionLevel[];
  readonly from: number;
}

/**
 * Whether an action object is the one a change's approval must name (rule 90, operation `check_permissions_action`): of the kind `app`, for
 * this connection and this change's request, naming the connector and its reserved tool, and holding a field for each offered class, lowest
 * first, true exactly when it is wanted on, then `from`, the version replaced. Labels are the device's words and aren't read.
 */
export function checkPermissionsAction(object: ActionMembers, input: PermissionsActionInput): boolean {
  if (
    object.kind !== "app" ||
    object.connection !== input.connection ||
    object.run !== input.request ||
    object.app !== input.connector ||
    object.tool !== permissionsTool(input.connector) ||
    object.version !== PERMISSIONS_ACTION_VERSION
  ) {
    return false;
  }
  const fields = object.fields;
  const offered = inOrder(input.offered);
  if (!Array.isArray(fields) || fields.length !== offered.length + 1) {
    return false;
  }
  const wanted = new Set(input.wanted);
  const classesMatch = offered.every((cls, at) => fieldOf(fields[at], cls) === wanted.has(cls));
  return classesMatch && fieldOf(fields[offered.length], PERMISSIONS_FROM_FIELD) === input.from;
}

/** The fields a device's action object for a change holds (rule 90), with its own words for each class: what `checkPermissionsAction` reads. */
export function permissionsActionFields(
  offered: readonly PermissionLevel[],
  wanted: readonly PermissionLevel[],
  from: number,
  label: (cls: PermissionLevel) => string,
): { name: string; label: string; value: boolean | number }[] {
  return [
    ...inOrder(offered).map((cls) => ({ name: cls, label: label(cls), value: wanted.includes(cls) })),
    { name: PERMISSIONS_FROM_FIELD, label: "Replaces version", value: from },
  ];
}

function fieldOf(field: unknown, name: string): unknown {
  if (typeof field !== "object" || field === null || Reflect.get(field, "name") !== name) {
    return undefined;
  }
  return Reflect.get(field, "value");
}

function inOrder(levels: readonly PermissionLevel[]): PermissionLevel[] {
  return permissionLevels.filter((level) => levels.includes(level));
}

/**
 * A class's switch as the account's Permissions panel names it, by what the connector serves (`serves`): mail, a calendar, both, or another
 * app. One table, so a refusal names the very switch the person sees.
 */
export function classTitle(serves: readonly string[], cls: PermissionLevel): string {
  const mail = serves.includes("mail");
  const calendar = serves.includes("calendar");
  if (mail) {
    return CLASS_TITLES[calendar ? "both" : "mail"][cls];
  }
  return CLASS_TITLES[calendar ? "calendar" : "app"][cls];
}

const CLASS_TITLES: Record<"mail" | "both" | "calendar" | "app", Record<PermissionLevel, string>> = {
  mail: { read: "Read your mail", draft: "Write drafts", act: "Send email" },
  both: { read: "Read your mail and calendar", draft: "Write drafts", act: "Send email and add events" },
  calendar: { read: "See your calendar", draft: "Draft events", act: "Add and change events" },
  app: { read: "Look things up", draft: "Add and change things", act: "Act for you" },
};
