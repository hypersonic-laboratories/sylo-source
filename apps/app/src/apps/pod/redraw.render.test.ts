/**
 * A new day while the person types in an open app, in a real browser: the app runs in the very documents the web host builds (features/apps-host/document.ts), its messages
 * pass through the very bridge and frame link the host runs, and the redraw goes through the very hold the app's screen uses (./redraw.ts). The day turns over while words
 * are in the app's field: they stay, and once the field is emptied and left the app is drawn again on the new day. Needs a Chrome (../../ui/headlessChrome.ts); a machine with
 * none skips it (SYLO_REQUIRE_CHROME=1 makes it fail).
 */
import { describe, expect, it } from "vitest";
import { appHostDocument } from "@/features/apps-host/document";
import { chrome, measureLive, node, REQUIRE, readFileSync } from "@/ui/headlessChrome";

const strip = (url: URL) => {
  const { stripTypeScriptTypes } = node.getBuiltinModule("node:module") as { stripTypeScriptTypes(code: string): string };
  return stripTypeScriptTypes(readFileSync(url, "utf8"))
    .replace(/^import .*$/gmu, "")
    .replace(/^export /gmu, "");
};
const HOST = new URL("../../features/apps-host/", import.meta.url);

// The app shows the day it was started with and reports what it holds through kv.set. On the first day the person types into its field; later they send it (the app
// empties the field) and leave it.
const APP = `<!doctype html><input id="f"><p id="day"></p><script>
var f = document.getElementById("f");
sylo.context().then(function (c) {
  document.getElementById("day").textContent = c.today;
  sylo.kv.set("drawn", c.today);
  if (c.today !== "2026-11-19") return;
  setTimeout(function () { f.focus(); f.value = "milk"; f.dispatchEvent(new Event("input", { bubbles: true })); }, 300);
  setInterval(function () { sylo.kv.set("field", f.value); }, 200);
  setTimeout(function () { f.value = ""; f.blur(); }, 3000);
});
</script>`;

// An app that puts the cursor in its empty field when it opens: nothing is typed, so the new day is drawn at once. Headless Chrome gives a frame inside a frame no focus,
// so the field's focus is stood in for as the frame sees one: the document's active element is the field, and focusin is fired on it.
const AUTOFOCUS = `<!doctype html><input id="f" autofocus><p id="day"></p><script>
var f = document.getElementById("f");
f.focus();
Object.defineProperty(document, "activeElement", { get: function () { return f; }, configurable: true });
f.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
sylo.context().then(function (c) { document.getElementById("day").textContent = c.today; sylo.kv.set("drawn", c.today); });
</script>`;

// The same as the first, but on the first day, with words still in its field, the app reloads its own document.
const RELOADS = APP.replace('setTimeout(function () { f.value = ""; f.blur(); }, 3000);', "setTimeout(function () { location.reload(); }, 3000);");

function hostPage(doc: string): string {
  return `<!doctype html><meta charset=utf-8><pre id="out">null</pre><script>
${strip(new URL("wire.ts", HOST))}
${strip(new URL("../../../../../packages/bundle/src/api.ts", HOST))}
${strip(new URL("bridge.ts", HOST))}
${strip(new URL("frameLink.ts", HOST))}
${strip(new URL("./redraw.ts", import.meta.url))}
var day = "2026-11-19";
var drawn = [];
var draws = 0;
var fieldAtTurn = null;
var drawsAtTurn = null;
var frame = document.createElement("iframe");
frame.setAttribute("sandbox", "allow-scripts allow-forms");
var doc = ${JSON.stringify(doc).replaceAll("<", "\\u003c")};
var lastField = null;
var redraws = heldRedraw(function () { draws++; frame.srcdoc = doc; });
var bridge = createBridge({ manifest: { name: "Probe", tables: {}, capabilities: [] }, handlers: {
  context: function () { return { timeZone: "UTC", today: day, now: Date.now() }; },
  "kv.set": function (a) { if (a.key === "drawn") drawn.push(a.value); else lastField = a.value; return null; },
  "view.editing": function (a) { var on = readEditing(a); if (on !== undefined) redraws.editing(on); return null; }
} });
frame.srcdoc = doc;
document.body.appendChild(frame);
linkFrame(window, frame, bridge);
setTimeout(function () { day = "2026-11-20"; redraws.want(); }, 1500);
setTimeout(function () { fieldAtTurn = lastField; drawsAtTurn = draws; }, 2500);
setTimeout(function () { document.getElementById("out").textContent = JSON.stringify({ drawn: drawn, draws: draws, fieldAtTurn: fieldAtTurn, drawsAtTurn: drawsAtTurn }); }, 6000);
</script>`;
}

type Seen = { drawn: string[]; draws: number; fieldAtTurn: string | null; drawsAtTurn: number };

describe("a new day while the person types in an open app", () => {
  it.skipIf(!REQUIRE)("has a Chrome to run it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome).not.toBeNull();
  });

  it.skipIf(!chrome)(
    "keeps what they typed, and draws the app on the new day once they are done",
    () => {
      const got = chrome ? (measureLive(chrome, hostPage(appHostDocument(APP, "Probe"))) as Seen | null) : null;
      expect(got, "the page never answered").not.toBeNull();
      expect(got?.drawsAtTurn, "the app was drawn again while the person was typing").toBe(0);
      expect(got?.fieldAtTurn).toBe("milk");
      expect(got?.draws).toBe(1);
      expect(got?.drawn).toEqual(["2026-11-19", "2026-11-20"]);
    },
    60_000,
  );

  it.skipIf(!chrome)(
    "draws the new day at once over an empty field that has the cursor",
    () => {
      const got = chrome ? (measureLive(chrome, hostPage(appHostDocument(AUTOFOCUS, "Probe"))) as Seen | null) : null;
      expect(got, "the page never answered").not.toBeNull();
      expect(got?.drawsAtTurn, "an empty focused field held the new day").toBe(1);
      expect(got?.drawn).toEqual(["2026-11-19", "2026-11-20"]);
    },
    60_000,
  );

  it.skipIf(!chrome)(
    "draws the waiting new day once the app has reloaded its own document",
    () => {
      const got = chrome ? (measureLive(chrome, hostPage(appHostDocument(RELOADS, "Probe"))) as Seen | null) : null;
      expect(got, "the page never answered").not.toBeNull();
      expect(got?.drawsAtTurn, "the app was drawn again while the person was typing").toBe(0);
      expect(got?.draws, "the new day stayed held after the app's document was replaced").toBe(1);
      expect(got?.drawn.at(-1)).toBe("2026-11-20");
    },
    60_000,
  );
});
