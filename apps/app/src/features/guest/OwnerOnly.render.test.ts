/** What stands over every page of the app is the owner's: a guest's page mounts none of it, and every such host in the root layout is held to that. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { setGuest } from "@/core/guest";
import { OwnerOnly } from "./OwnerOnly";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const drawn = () => renderToStaticMarkup(createElement(OwnerOnly, null, createElement("i", { id: "banner" })));

describe("what is the owner's over every page", () => {
  afterEach(() => setGuest(false));

  it("is not mounted on a guest's page, and is on any other", () => {
    expect(drawn()).toContain("banner");
    setGuest(true);
    expect(drawn()).toBe("");
  });

  it("holds every host the root layout puts over the pages", () => {
    const layout = fs.readFileSync(new URL("../../app/_layout.tsx", import.meta.url), "utf8");
    // the part of the root stack after its routes, with what OwnerOnly holds taken out: only the launch screen is left to mount
    const over = layout.slice(layout.indexOf("</Stack>\n"), layout.indexOf("</NavThemeProvider>", layout.indexOf("</Stack>\n")));
    const left = over.replace(/<OwnerOnly>[\s\S]*?<\/OwnerOnly>/g, "");
    expect(over).toContain("<BannerHost />");
    expect([...left.matchAll(/<([A-Z]\w*)/g)].map((m) => m[1])).toEqual(["LaunchCover"]);
    expect(layout).toMatch(/<OwnerOnly>\s*<BriefChangedNotice \/>\s*<\/OwnerOnly>/);
  });
});
