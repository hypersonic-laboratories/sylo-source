/**
 * Whose key it is: the control that has the focus, or the container that hears the key pass. The one rule for every handler that listens above a control
 * (a screen's window shortcuts, a list or a row, a dialog): a key pressed on a link, a button, a switch or a field is that control's, and the container
 * lets it be. A focused link owns Enter; Space never activates a link, and a list that treats Space as "preview" or Enter as "open the first one" must not
 * do it while a link in its footer has the focus (owner-ui-polish-3: the Library's storage line opened a file, a Mepedia chip opened its row's sheet).
 *
 *   const onKey = (e: KeyboardEvent) => {
 *     if (keyIsAControls(e, isMyTile)) return;   // a control has it, and it is none of mine
 *     …the container's own keys…
 *   };
 *
 * Decided from the event's target alone (the element that had the focus when the key went down), so it holds for a listener on the window in the capture
 * phase, which hears a key before the control does. `own` names the controls the container manages itself (the Library's tiles take Enter, Space and the
 * arrows from the grid's handler); any other control inside it keeps its keys.
 */

/** The parts of a DOM element this reads, so a test can stand in for one. */
export type KeyElement = {
  readonly tagName?: string;
  readonly id?: string;
  readonly isContentEditable?: boolean;
  readonly parentElement?: KeyElement | null;
  getAttribute?(name: string): string | null;
};

export type KeyLike = { readonly key: string; readonly target?: unknown; readonly isComposing?: boolean };

/** Elements the browser itself makes a control. */
const NATIVE = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
/** Elements that are fields: every key typed there is theirs. */
const FIELDS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

/** Roles that make a drawn element a control (react-native-web draws a Pressable with a role as a div). */
const CONTROL_ROLES = new Set([
  "link",
  "button",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "checkbox",
  "radio",
  "option",
  "slider",
  "spinbutton",
  "textbox",
  "searchbox",
  "combobox",
  "treeitem",
  "separator",
]);
/** Roles whose own arrows, Home and End move a value or a choice: the arrows are theirs too. */
const ARROW_ROLES = new Set([
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "radio",
  "option",
  "slider",
  "spinbutton",
  "textbox",
  "searchbox",
  "combobox",
  "treeitem",
  "separator",
]);
const NAVIGATION = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/** Enter and Space: the two keys that activate a control. */
export const isActivationKey = (key: string): boolean => key === "Enter" || key === " " || key === "Spacebar";

const roleOf = (el: KeyElement): string | null => el.getAttribute?.("role") ?? null;

const isField = (el: KeyElement): boolean => {
  if (el.isContentEditable === true) return true;
  if (el.tagName !== undefined && FIELDS.has(el.tagName.toUpperCase())) return true;
  const role = roleOf(el);
  return role === "textbox" || role === "searchbox";
};

/** The nearest control at or above `target`: the link a key was pressed on, the button, the field. Null when the key was pressed on no control (the page, a tile's row of words). */
export function controlOf(target: unknown): KeyElement | null {
  for (let el = target as KeyElement | null | undefined, hops = 0; el && hops < 64; el = el.parentElement, hops++) {
    if (el.tagName === undefined && el.getAttribute === undefined) return null;
    const tag = el.tagName?.toUpperCase();
    if (tag !== undefined && NATIVE.has(tag)) return el;
    if (el.isContentEditable === true) return el;
    const role = roleOf(el);
    if (role !== null && CONTROL_ROLES.has(role)) return el;
  }
  return null;
}

/**
 * Whether this key is a focused control's, so a container hearing it must let it be: any key typed in a field; Enter and Space on any other control (a link,
 * a button, a switch); the arrows, Home and End on a control that moves a value or a choice with them (a slider, a radio, a tab). A key on a control that
 * `own` claims is the container's, and so is one pressed on no control at all.
 */
export function keyIsAControls(event: KeyLike, own?: (control: KeyElement) => boolean): boolean {
  const control = controlOf(event.target);
  if (control === null) return false;
  if (own?.(control) === true) return false;
  if (isField(control)) return true;
  if (isActivationKey(event.key)) return true;
  if (NAVIGATION.has(event.key)) {
    const role = roleOf(control);
    return (role !== null && ARROW_ROLES.has(role)) || control.tagName?.toUpperCase() === "SELECT";
  }
  return false;
}
