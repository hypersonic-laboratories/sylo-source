/**
 * The frame tells the device the screen's own background (bundle rule 48), in a real browser: an app whose body is a dark blue runs in the very documents the web
 * host builds (features/apps-host/document.ts), its messages pass through the very bridge and frame link the host runs, and the host hears the colour once the screen has drawn,
 * though the app made no call of its own. Needs a Chrome (../../ui/headlessChrome.ts); a machine with none skips it (SYLO_REQUIRE_CHROME=1 makes it fail).
 */
import { describe, expect, it } from "vitest";
import { appHostDocument } from "@/features/apps-host/document";
import { chrome, measureLive, node, REQUIRE, readFileSync } from "@/ui/headlessChrome";
import { readThemeColor } from "./theme";

// the frame's own files, read as source into the probe page
const HOST = new URL("../../features/apps-host/", import.meta.url);

const strip = (name: string) => {
  const { stripTypeScriptTypes } = node.getBuiltinModule("node:module") as { stripTypeScriptTypes(code: string): string };
  return stripTypeScriptTypes(readFileSync(new URL(name, HOST), "utf8"))
    .replace(/^import .*$/gmu, "")
    .replace(/^export /gmu, "");
};

const APP = `<!doctype html><style>body { margin: 0; background: #0e1a2b; color: #fff; }</style><p>Hello</p>`;
// the colour on the page and a body left see-through: the frame falls back to the page's
const ON_HTML = `<!doctype html><style>html { background: rgb(250, 240, 230); } body { margin: 0; }</style><p>Hello</p>`;

function hostPage(srcdoc: string): string {
  return `<!doctype html><meta charset=utf-8><pre id="out">null</pre><script>
${strip("wire.ts")}
${strip("../../../../../packages/bundle/src/api.ts")}
${strip("bridge.ts")}
${strip("frameLink.ts")}
var told = [];
var bridge = createBridge({ manifest: { name: "Probe", tables: {}, capabilities: [] }, handlers: { "view.theme": function (a) { told.push(a); return null; } } });
var frame = document.createElement("iframe");
frame.setAttribute("sandbox", "allow-scripts allow-forms");
frame.srcdoc = ${JSON.stringify(srcdoc).replaceAll("<", "\\u003c")};
document.body.appendChild(frame);
linkFrame(window, frame, bridge);
setTimeout(function () { document.getElementById("out").textContent = JSON.stringify({ told: told }); }, 3000);
</script>`;
}

describe("the frame tells the device the screen's background", () => {
  it.skipIf(!REQUIRE)("has a Chrome to run it with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome).not.toBeNull();
  });

  it.skipIf(!chrome)(
    "says the body's colour by itself once the screen has drawn, and the device reads it as six hex digits",
    () => {
      const got = chrome ? (measureLive(chrome, hostPage(appHostDocument(APP, "Probe"))) as { told: { background: string }[] } | null) : null;
      expect(got?.told.length, "the frame never said its colour").toBeGreaterThan(0);
      expect(readThemeColor(got?.told[0])).toBe("#0e1a2b");
    },
    60_000,
  );

  it.skipIf(!chrome)(
    "says the page's colour where the body is see-through",
    () => {
      const got = chrome ? (measureLive(chrome, hostPage(appHostDocument(ON_HTML, "Probe"))) as { told: { background: string }[] } | null) : null;
      expect(got?.told.length, "the frame never said its colour").toBeGreaterThan(0);
      expect(readThemeColor(got?.told[0])).toBe("#faf0e6");
    },
    60_000,
  );
});
