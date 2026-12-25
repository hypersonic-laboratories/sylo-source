// What a reply takes of the page's selection: only words inside the one bubble, in a real browser, since the selection is the browser's own.
import { describe, expect, it } from "vitest";

import { chrome, measure, node, REQUIRE, readFileSync } from "../../ui/headlessChrome";
import { offerSelected, selectedWords } from "./selected-words";

const { stripTypeScriptTypes } = node.getBuiltinModule("node:module") as { stripTypeScriptTypes: (code: string) => string };
const source = stripTypeScriptTypes(readFileSync(new URL("./selected-words.ts", import.meta.url), "utf8")).replace(/^export /gm, "");

const page = `<!doctype html><meta charset="utf-8"><div><div id="a"><p id="a1">Booked for 8.</p><p id="a2">By the window.</p></div><button></button></div><div id="b"><p id="b1">Great, thanks.</p></div>
<pre id="out"></pre><script>${source}
const at = (id) => document.getElementById(id).firstChild;
const take = (from, start, to, end) => {
  const selection = getSelection();
  selection.removeAllRanges();
  selection.setBaseAndExtent(from, start, to, end);
  return selectionIn(document.getElementById("a"));
};
const out = {
  part: take(at("a1"), 7, at("a1"), 12),
  blocks: take(at("a1"), 7, at("a2"), 6),
  tripleClick: take(at("a2"), 0, document.getElementById("b1"), 0),
  across: take(at("a2"), 0, at("b1"), 5),
  elsewhere: take(at("b1"), 0, at("b1"), 5),
  none: take(at("a1"), 3, at("a1"), 3),
};
document.getElementById("out").textContent = JSON.stringify(out);
</script>`;

describe("the words selected in a message", () => {
  it("are read from whoever draws them, for as long as they do", () => {
    const stop = offerSelected(() => "for 8");
    expect(selectedWords()).toBe("for 8");
    const other = offerSelected(() => "the window");
    stop();
    expect(selectedWords()).toBe("the window");
    other();
    expect(selectedWords()).toBe("");
  });

  it.skipIf(chrome === null && !REQUIRE)("are the page's selection inside the bubble, and none that takes in another's words", () => {
    expect(measure(chrome as string, page)).toEqual({
      part: "for 8",
      blocks: "for 8.\n\nBy the",
      tripleClick: "By the window.",
      across: "",
      elsewhere: "",
      none: "",
    });
  });
});
