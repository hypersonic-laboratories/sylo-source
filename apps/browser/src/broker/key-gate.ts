// The gate that keeps a typed key out of a secret-class field (the browser-box spec, rule 70.4). The box reads where the focus is, decides the
// element is not secret-class, and sends the key; between the read and the key, which is a few milliseconds, a page's script can move the focus
// into a password, and the key goes there. Reading again can't close that gap, as the key is delivered by Chrome later than any read. So the
// decision is carried into the page: the box tells the page which element it checked, and the page, at the moment a trusted key event reaches
// its window, lets it on only if that element still has the focus and still reads as it did. The gate lives in a script world of the box's own,
// which the page's scripts can't reach, and listens on the window in the capture phase.
//
// What the gate promises, and what it does not. It promises that Sylo sends no key while it can see a secret-class field has the focus, and that a
// page cannot steer Sylo's keys into a secret-class field of another origin (a frame): a key that arrives there finds no element armed in that
// frame, or one that no longer has the focus, and is stopped. It does not defend against script of the document the key is typed into: a page's
// own script already receives every key Sylo sends it, so a page that moves the focus to a password of its own document, or stops a key before the
// gate sees it, gets nothing it did not get from the key. The one cheap hardening: the listeners are put back with every arm, so a document the
// page rewrites with `document.open()`, which erases them, has them again for the next key.
//
// The gate is on only while a call types. It is a short lease that the box renews, in every frame of the tab, while the call runs, and it never
// goes past the call's end: a box that dies leaves the person unable to type for a few seconds, not for the call's whole time. A frame the box
// has not armed an element in blocks every trusted key event while it is on, so a frame the page makes meanwhile is covered too.
import { factsOf } from "./secret.ts";

/** The script world the box reads the focus in and runs the gate in: one world per frame, whatever made it. */
export const GATE_WORLD = "sylo-focus";

/** The DevTools methods that put a script in each document that starts, and take it out. */
// biome-ignore lint/security/noSecrets: DevTools method names, whose capitals read as entropy.
export const ADD_SCRIPT = "Page.addScriptToEvaluateOnNewDocument";
// biome-ignore lint/security/noSecrets: DevTools method names, whose capitals read as entropy.
export const REMOVE_SCRIPT = "Page.removeScriptToEvaluateOnNewDocument";

/** How long an armed element stays good if the box says nothing more. */
export const ARM_LEASE_MS = 2_000;
/** How long the gate stays on past the box's last word, and how often the box renews it, in every frame, while its call runs. */
export const GATE_LEASE_MS = 5_000;
export const GATE_BEAT_MS = 1_500;
/** How much past a call's deadline the gate may stay on, and the longest a gate stays on for one call, whatever its deadline. */
export const GATE_SLACK_MS = 1_000;
export const GATE_MAX_MS = 120_000;

/** The events the gate stops: the keys, and the text and composition they make. A key up that came after a key down is stopped like any. */
const STOPPED = ["keydown", "keypress", "keyup", "beforeinput", "textInput", "compositionstart", "compositionupdate", "compositionend"] as const;

/** The attributes the box's secret-class rules read of an element (`factsOf`): a change to one of them makes the element something else. */
const PRINTED = ["type", "autocomplete", "id", "name"] as const;

/**
 * The page side, run once in a document's gate world (the world exists for the frame already: it is the one the box reads the focus in). It adds
 * the listeners; they do nothing until a call turns the gate on. `holds` is whether an element is the focus, in its own tree and in each shadow
 * root's host above it: a closed root answers `activeElement` to a script that holds the root, as this one does by `getRootNode`.
 */
export const INSTALL_SCRIPT = `(function () {
  if (globalThis.__syloGate !== undefined) { return; }
  var gate = { on: 0, until: 0, armedUntil: 0, node: null, print: "", blocked: 0 };
  globalThis.__syloGate = gate;
  var printed = ${JSON.stringify(PRINTED)};
  gate.printOf = function (node) {
    var parts = [];
    for (var index = 0; index < printed.length; index++) {
      var value = node.getAttribute === undefined ? null : node.getAttribute(printed[index]);
      parts.push(value === null ? "" : value);
    }
    return parts.join("\\u0000");
  };
  gate.holds = function (node) {
    for (var at = node, depth = 0; depth < 64; depth++) {
      var root = at.getRootNode();
      if (root.activeElement !== at) { return false; }
      if (root.nodeType === 9) { return true; }
      at = root.host;
      if (at === null || at === undefined) { return false; }
    }
    return false;
  };
  var stop = function (event) {
    var now = Date.now();
    if (!event.isTrusted || now >= gate.on) { return; }
    var node = gate.node;
    if (node !== null && now < gate.armedUntil && gate.holds(node) && gate.printOf(node) === gate.print) { return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    // A key up that finds the focus moved on is stopped as any, but it is no text that was to be typed: it doesn't fail the call.
    if (event.type !== "keyup") { gate.blocked += 1; }
  };
  var types = ${JSON.stringify(STOPPED)};
  // Adding a listener that is there already changes nothing, so this is called again with every arm: \`document.open()\` erases them.
  gate.listen = function () {
    for (var index = 0; index < types.length; index++) { window.addEventListener(types[index], stop, true); }
  };
  gate.listen();
})()`;

/**
 * Turns the gate on in every document the script runs in, with no element armed: for a lease, and never past `until`, the call's end (a time on
 * this computer's clock, which the page shares).
 */
export function onScript(until: number): string {
  return `(function (until) {
  var gate = globalThis.__syloGate;
  if (gate === undefined) { return; }
  var now = Date.now();
  gate.until = until;
  gate.on = Math.min(until, now + ${GATE_LEASE_MS});
  gate.armedUntil = 0;
  gate.node = null;
  gate.blocked = 0;
  gate.listen();
})(${Math.trunc(until)})`;
}

/** Run in a frame's gate world: renews the gate for another lease, never past the call's end; answers whether the gate is on in the frame. */
export const RENEW_EXPRESSION = `(function () {
  var gate = globalThis.__syloGate;
  if (gate === undefined) { return false; }
  var now = Date.now();
  if (gate.until > now) { gate.on = Math.min(gate.until, now + ${GATE_LEASE_MS}); }
  gate.listen();
  return gate.on > now;
})()`;

/**
 * Called on an element (as `this`), in the gate world of its frame: arms it, so key events pass while it is the focus and reads as it does now.
 * Answers what it printed, which the box compares with what it read of the element a moment before, or null when the gate isn't in the frame.
 */
export const ARM_FUNCTION = `function () {
  var gate = globalThis.__syloGate;
  if (gate === undefined) { return null; }
  var now = Date.now();
  gate.listen();
  gate.node = this;
  gate.print = gate.printOf(this);
  gate.armedUntil = now + ${ARM_LEASE_MS};
  if (gate.until > now) { gate.on = Math.min(gate.until, now + ${GATE_LEASE_MS}); }
  return gate.print;
}`;

/** Run in a frame's gate world: turns the gate off and answers how many key events that were to type something it stopped since it came on. */
export const OFF_EXPRESSION = `(function () {
  var gate = globalThis.__syloGate;
  if (gate === undefined) { return 0; }
  var blocked = gate.blocked;
  gate.on = 0;
  gate.until = 0;
  gate.armedUntil = 0;
  gate.node = null;
  gate.blocked = 0;
  return blocked;
})()`;

/** What `ARM_FUNCTION` prints for an element whose attributes `DOM.describeNode` gave as a flat list of names and values. */
export function printOf(attributes: readonly string[]): string {
  const facts = factsOf(attributes, "");
  return [facts.type, facts.autocomplete, facts.id, facts.name].map((each) => each ?? "").join("\u0000");
}

/** The time, on this computer's clock, that a gate for a call with this much time left ends at: a little past the call, and never `GATE_MAX_MS` on. */
export function gateEnd(now: number, remainingMs: number): number {
  return now + Math.min(Math.max(remainingMs, 0), GATE_MAX_MS) + GATE_SLACK_MS;
}
