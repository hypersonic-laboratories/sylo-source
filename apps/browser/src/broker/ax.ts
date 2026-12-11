// Chrome's accessibility tree, as the DevTools protocol gives it, read into the nodes the observation writes (the browser-box spec, rule 34):
// each node's role word by what Chrome reports, its name, value, level and states, and whether Chrome marks it ignored or hidden.
import { FIELD_ROLES } from "@sylo/protocol/box/observation";
import type { NodeState, RoleWord } from "@sylo/protocol/box/ops";
import type { PageNode } from "./observation.ts";

/** A value as the DevTools protocol's Accessibility domain gives one. */
export interface AxValue {
  readonly type?: string;
  readonly value?: unknown;
}

export interface AxProperty {
  readonly name: string;
  readonly value: AxValue;
}

/** One node of `Accessibility.getFullAXTree`. */
export interface AxNode {
  readonly nodeId: string;
  readonly ignored: boolean;
  readonly role?: AxValue;
  readonly name?: AxValue;
  readonly value?: AxValue;
  readonly properties?: readonly AxProperty[];
  readonly parentId?: string;
  readonly childIds?: readonly string[];
  // biome-ignore lint/style/useNamingConvention: the DevTools protocol's own name.
  readonly backendDOMNodeId?: number;
}

// Chrome's role names, lowercased: its ARIA roles and its own, for buttons that pop up or toggle, options in a select, and its text.
const ROLES: ReadonlyMap<string, RoleWord> = new Map<string, RoleWord>([
  ["button", "button"],
  ["togglebutton", "button"],
  ["popupbutton", "button"],
  ["link", "link"],
  ["textbox", "textbox"],
  ["textfield", "textbox"],
  ["textfieldwithcombobox", "combobox"],
  ["searchbox", "searchbox"],
  ["combobox", "combobox"],
  ["comboboxselect", "combobox"],
  ["comboboxmenubutton", "combobox"],
  ["listbox", "listbox"],
  ["option", "option"],
  ["menulistoption", "option"],
  ["listboxoption", "option"],
  ["checkbox", "checkbox"],
  ["radio", "radio"],
  ["radiobutton", "radio"],
  ["switch", "switch"],
  ["slider", "slider"],
  ["spinbutton", "spinbutton"],
  ["tab", "tab"],
  ["menuitem", "menuitem"],
  ["menuitemcheckbox", "menuitem"],
  ["menuitemradio", "menuitem"],
  ["treeitem", "treeitem"],
  ["heading", "heading"],
  ["statictext", "text"],
  ["image", "image"],
  ["img", "image"],
  ["dialog", "dialog"],
  ["alertdialog", "dialog"],
  ["alert", "alert"],
]);

// The roles only a rich observation lists (rule 197), kept apart so an editable region or a field never takes one of them for its role.
const RICH_ROLES: ReadonlyMap<string, RoleWord> = new Map<string, RoleWord>([
  ["status", "status"],
  ["table", "table"],
  ["grid", "table"],
  ["treegrid", "table"],
  ["row", "row"],
  ["cell", "cell"],
  ["gridcell", "cell"],
  ["columnheader", "header"],
  ["rowheader", "header"],
]);

// A page's landmarks and its forms, which only an outline lists, and an observation of one of them alone (rule 199): each landmark by the kind Chrome reports.
const OUTLINE_ROLES: ReadonlyMap<string, RoleWord> = new Map<string, RoleWord>([
  ["main", "region"],
  ["navigation", "region"],
  ["banner", "region"],
  ["contentinfo", "region"],
  ["complementary", "region"],
  ["search", "region"],
  ["region", "region"],
  ["form", "form"],
]);

const TEXT_ENTRY: ReadonlySet<string> = new Set(["textbox", "searchbox", "combobox"]);

/** What the box knows of a node beyond its accessibility node: whether it's a password field, which Chrome reports as a text field. */
export interface NodeFacts {
  readonly password: boolean;
}

/** A node's role word, by what Chrome reports; a field whose input type is `password` is a `password` whatever its role. */
export function roleWordOf(node: Pick<AxNode, "role" | "properties">, facts: NodeFacts, parentEditable = false): RoleWord | undefined {
  const reported = typeof node.role?.value === "string" ? node.role.value.toLowerCase() : "";
  const role = ROLES.get(reported);
  if (facts.password && (role === undefined || TEXT_ENTRY.has(role))) {
    return "password";
  }
  // An editable region (contenteditable) is a text field whatever role its element has; only its outermost node is.
  if (role === undefined && property(node, "editable") !== undefined && !parentEditable) {
    return "textbox";
  }
  return role ?? RICH_ROLES.get(reported) ?? OUTLINE_ROLES.get(reported);
}

/** The kind of a landmark or a form as Chrome reports it (`main`, `navigation`, `form`): what an outline calls one that has no name of its own (rule 199). */
export function landmarkOf(node: Pick<AxNode, "role">): string | undefined {
  const reported = typeof node.role?.value === "string" ? node.role.value.toLowerCase() : "";
  return OUTLINE_ROLES.has(reported) ? reported : undefined;
}

/** A link's address as Chrome resolved it, or none: written only where a call asks for links' addresses (rule 199). */
export function linkOf(node: Pick<AxNode, "properties">): string | undefined {
  const url = property(node, "url");
  return typeof url === "string" && url !== "" ? url : undefined;
}

function property(node: Pick<AxNode, "properties">, name: string): unknown {
  return node.properties?.find((each) => each.name === name)?.value.value;
}

/** Whether a node is a field a person fills in, which may be secret-class (rule 67): a text, search, list or number field, or an editable region. */
export function isFieldNode(node: Pick<AxNode, "role" | "properties">): boolean {
  const role = roleWordOf(node, { password: false });
  return role !== undefined && FIELD_ROLES.has(role);
}

/** A node's accessible name as Chrome computes it, or nothing. */
export function axName(node: Pick<AxNode, "name">): string {
  return text(node.name);
}

/** The states rule 35 writes, from what Chrome reports; `statesFor` in the writer keeps them to the roles that take them. */
export function statesOf(node: Pick<AxNode, "properties">): NodeState[] {
  const states: NodeState[] = [];
  const on = (name: string): boolean => property(node, name) === true;
  if (on("focused")) {
    states.push("focused");
  }
  if (on("disabled")) {
    states.push("disabled");
  }
  if (on("required")) {
    states.push("required");
  }
  const invalid = property(node, "invalid");
  if (invalid !== undefined && invalid !== "false" && invalid !== false) {
    states.push("invalid");
  }
  if (on("readonly")) {
    states.push("readonly");
  }
  const checked = property(node, "checked");
  if (checked === "true" || checked === true) {
    states.push("checked");
  } else if (checked === "false" || checked === false) {
    states.push("unchecked");
  } else if (checked === "mixed") {
    states.push("mixed");
  }
  if (on("selected")) {
    states.push("selected");
  }
  const expanded = property(node, "expanded");
  if (expanded === true) {
    states.push("expanded");
  } else if (expanded === false) {
    states.push("collapsed");
  }
  return states;
}

function text(value: AxValue | undefined): string {
  const raw = value?.value;
  return typeof raw === "string" || typeof raw === "number" ? String(raw) : "";
}

export interface TreeInput {
  /** Every node of one frame's tree. */
  readonly nodes: readonly AxNode[];
  /** Makes a node's key from its DOM node, or its accessibility id for one without. */
  readonly keyOf: (node: AxNode) => string;
  /** The DOM nodes of password fields. */
  readonly passwords: ReadonlySet<number>;
  /** The DOM nodes of secret-class fields (rule 67), password fields among them. */
  readonly secrets: ReadonlySet<number>;
  /** The fields their device fills in, by DOM node, and what each takes: a sign-in's username, password or one-time code (rule 35). */
  readonly fills?: ReadonlyMap<number, "username" | "password" | "code">;
  /** A child frame's top nodes, by the DOM node of the frame element that holds it. */
  readonly frames: ReadonlyMap<number, readonly PageNode[]>;
  /**
   * The DOM nodes the page lays out but does not show, being inside an element drawn fully transparent (change `eyes-and-hands`): their words, a heading, a
   * picture, an alert or a status, are not listed, so a banner drawn in advance and shown later is not read as shown. A control there keeps its line.
   */
  readonly unseen?: ReadonlySet<number>;
}

/** The roles whose lines say only what the page shows: what a node the page does not show loses (change `eyes-and-hands`). */
const SHOWN_ONLY: ReadonlySet<string> = new Set(["text", "heading", "image", "alert", "status"]);

// Whether a node's line says only what the page shows, and the page does not show it.
function isUnseen(unseen: ReadonlySet<number> | undefined, dom: number | undefined, role: RoleWord | undefined): boolean {
  return dom !== undefined && role !== undefined && SHOWN_ONLY.has(role) && unseen?.has(dom) === true;
}

/**
 * One frame's accessibility tree as nodes: its root, with each child frame's nodes in place under its frame's node. A secret-class field
 * keeps its name and states, and has no value and no children, which are its own text: only `filled` says it holds something (rule 69).
 */
export function treeOf(input: TreeInput): PageNode | undefined {
  const byId = new Map(input.nodes.map((node) => [node.nodeId, node]));
  const root = input.nodes.find((node) => node.parentId === undefined || !byId.has(node.parentId));
  const seen = new Set<string>();
  const build = (node: AxNode, parentEditable: boolean): PageNode => {
    seen.add(node.nodeId);
    const dom = node.backendDOMNodeId;
    const password = dom !== undefined && input.passwords.has(dom);
    const secret = password || (dom !== undefined && input.secrets.has(dom));
    const inside = parentEditable || property(node, "editable") !== undefined;
    const children = secret
      ? []
      : (node.childIds ?? []).flatMap((id) => {
          const child = byId.get(id);
          return child === undefined || seen.has(id) ? [] : [build(child, inside)];
        });
    const framed = dom === undefined || secret ? undefined : input.frames.get(dom);
    const role = roleWordOf(node, { password }, parentEditable);
    return {
      key: input.keyOf(node),
      role,
      ...partOf(node, role),
      ...facetsOf(node, secret, dom === undefined ? undefined : input.fills?.get(dom), isUnseen(input.unseen, dom, role)),
      children: framed === undefined ? children : [...children, ...framed],
    };
  };
  return root === undefined ? undefined : build(root, false);
}

// What only rule 199's observations write of a node: a landmark's or a form's kind, and a link's address.
function partOf(node: AxNode, role: RoleWord | undefined): Pick<PageNode, "landmark" | "href"> {
  const landmark = role === "region" || role === "form" ? landmarkOf(node) : undefined;
  const href = role === "link" ? linkOf(node) : undefined;
  return { ...(landmark === undefined ? {} : { landmark }), ...(href === undefined ? {} : { href }) };
}

// What a node's line may say: its name, its value but a secret-class field's, its level and states, and `filled` for a secret-class field
// that holds something (rule 69).
function facetsOf(
  node: AxNode,
  secret: boolean,
  fills: "username" | "password" | "code" | undefined,
  unseen: boolean,
): Pick<PageNode, "name" | "value" | "level" | "states" | "ignored"> {
  const level = property(node, "level");
  const states = [...statesOf(node), ...(fills === undefined ? [] : [`fills-${fills}` as const])];
  return {
    name: text(node.name),
    ...(node.value === undefined || secret ? {} : { value: text(node.value) }),
    ...(typeof level === "number" ? { level } : {}),
    states: secret && text(node.value) !== "" ? [...states, "filled"] : states,
    ignored: unseen || node.ignored || property(node, "hidden") === true,
  };
}
