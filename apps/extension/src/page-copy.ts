// What the person copies in the page they hold, read from the page and never from the computer's clipboard: the person's own Chrome keeps every other
// app's clipboard to itself, and a copy made here must not reach it either. Three scripts, all run in the page's own world by the extension while a
// viewer holds the browser and has said it takes copies (the browser-box spec, rule 150):
//
//   HOOK    notes what the page copies: `navigator.clipboard.writeText` and `write`, and the `copy` and `cut` events (the person's Ctrl or Command and C,
//           `execCommand("copy")`), with what the page puts on the event's data. It changes nothing the page sees except that it is noted, and it is put
//           in before each tap or key of the person's, so a page that loaded since is covered.
//   TAKE    answers the text noted since the last look, and forgets it.
//   SELECTED answers the text selected in the page now (the Copy button), for a page that has not copied.
//
// A page can read and write what the hook notes, and can call the notes itself: it can do no more than `writeText` lets it do, and the extension passes
// the text on only in the moment after the person's own input (views.ts), only to the device that holds the browser, and never to the cloud. The hook clears
// its note every time it runs, which is before each input of the person's, so a text left in the page by anything but their own input is never passed on.
// The note's name is made for each view, but a page can still find it (a symbol of the global registry is listed by its own world): nothing here depends on
// it being hidden, only on the window in which the extension and the device look.
import { MAX_COPIED_CHARS } from "@sylo/protocol/box/view";

/** The most a script in the page hands back: one character past the cap, so the extension can tell a text that is too long without being sent all of it. */
const MAX = MAX_COPIED_CHARS + 1;

/** The note the hook leaves in the page: a symbol of the global registry under a name made for the view, so a second run finds it and does not hook twice. */
const noteOf = (name: string): string => `Symbol.for(${JSON.stringify(name)})`;

/** The text selected in the page: a field's own selection (a password field's never), else the document's. Shared by the hook and by SELECTED. */
const SELECTED_FUNCTION = `function () {
    try {
      var el = document.activeElement;
      while (el && el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; }
      if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT")) {
        if (el.type === "password") { return ""; }
        var from = el.selectionStart;
        var to = el.selectionEnd;
        return typeof from === "number" && typeof to === "number" && to > from ? String(el.value).slice(from, to).slice(0, ${MAX}) : "";
      }
      var selection = window.getSelection();
      return selection ? String(selection).slice(0, ${MAX}) : "";
    } catch (error) { return ""; }
  }`;

export const hookSource = (name: string): string => `(function () {
  var key = ${noteOf(name)};
  try {
    var kept = globalThis[key];
    if (kept !== undefined) { kept.text = undefined; return 1; }
  } catch (error) { return 0; }
  var box = { text: undefined, event: undefined, override: undefined };
  try { Object.defineProperty(globalThis, key, { value: box }); } catch (error) { return 0; }
  var selected = ${SELECTED_FUNCTION};
  var note = function (text) { if (typeof text === "string" && text !== "") { box.text = text.slice(0, ${MAX}); } };
  var replace = function (proto, name, make) {
    try {
      var original = proto[name];
      if (typeof original !== "function") { return; }
      Object.defineProperty(proto, name, { value: make(original), writable: true, configurable: true });
    } catch (error) { /* a page that froze it is a page that copies another way */ }
  };
  if (typeof Clipboard === "function") {
    replace(Clipboard.prototype, "writeText", function (original) {
      return function writeText(text) { note(typeof text === "string" ? text : String(text)); return original.apply(this, arguments); };
    });
    replace(Clipboard.prototype, "write", function (original) {
      return function write(items) {
        try {
          for (var index = 0; items && index < items.length; index++) {
            var item = items[index];
            if (item && item.types && item.types.indexOf("text/plain") >= 0) {
              item.getType("text/plain").then(function (blob) { return blob.text(); }).then(note, function () {});
            }
          }
        } catch (error) { /* noted or not, the page's own write goes on */ }
        return original.apply(this, arguments);
      };
    });
  }
  if (typeof DataTransfer === "function") {
    replace(DataTransfer.prototype, "setData", function (original) {
      return function setData(type, value) {
        if (this === box.event && (type === "text/plain" || type === "text")) { box.override = String(value); }
        return original.apply(this, arguments);
      };
    });
  }
  var onCopy = function (event) {
    var before = selected();
    box.event = event.clipboardData;
    box.override = undefined;
    setTimeout(function () {
      var text = box.override !== undefined ? box.override : event.defaultPrevented ? undefined : before;
      box.event = undefined;
      box.override = undefined;
      note(text);
    }, 0);
  };
  window.addEventListener("copy", onCopy, true);
  window.addEventListener("cut", onCopy, true);
  return 1;
})()`;

export const takeSource = (name: string): string => `(function () {
  var box = globalThis[${noteOf(name)}];
  if (box === undefined || box === null || typeof box.text !== "string") { return null; }
  var text = box.text;
  box.text = undefined;
  return text.slice(0, ${MAX});
})()`;

export const SELECTED_SOURCE = `(${SELECTED_FUNCTION})()`;

/** The text a `Runtime.evaluate` of TAKE or SELECTED answered, or none: a page that made the answer anything but text gets nothing passed on. */
export function textOf(answer: unknown): string | undefined {
  const value = (answer as { result?: { type?: unknown; value?: unknown } } | undefined)?.result;
  return value?.type === "string" && typeof value.value === "string" && value.value !== "" ? value.value : undefined;
}
