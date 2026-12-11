/**
 * Where the research preview shows: the tag on each app's row and each app's own page (said there as well as drawn), never on the Hub's own name or its rows in the sidebar and in Manage apps (the apps are what is in preview, not the Hub), and the Hub's sheets
 * drawn once, by the Hub's layout, never by the frame each page stands on (the home stays mounted under a page, and a sheet portals out of a hidden
 * page, so a host per page opened the note two or three times at once). Fails when a title goes back to its own drawing or a host goes back to a page.
 */
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readFileSync } = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the research preview, where it shows", () => {
  it("an app's row on a shelf and an app's own page wear the tag, and a soul's or a skill's do not", () => {
    const parts = read("./parts.tsx");
    expect(parts).toMatch(
      /\{\.\.\.\(entry\.kind === "app" \? \{ tag: <PreviewTag testID=\{`hub-row-preview-\$\{entry\.id\}`\} \/>, said: PREVIEW_LINES\.tag \} : null\)\}/u,
    );
    expect(read("./HubDetail.tsx")).toContain('{entry.kind === "app" ? <PreviewTag testID="hub-detail-preview" /> : null}');
  });

  it("the Hub's own name wears none: its title, its row in the sidebar and its row in Manage apps", () => {
    const home = read("./HubHome.tsx");
    expect(home.match(/<HubTitle title=\{HUB_LINES\.title\} \/>/gu)).toHaveLength(2);
    expect(read("./hub-title.tsx")).not.toMatch(/PreviewTag|PREVIEW_LINES/u);
    const list = read("../sidechats/AppsList.tsx");
    expect(list.slice(list.indexOf("label={t`Hub`}"), list.indexOf('goTab("hub", close)'))).not.toMatch(/PreviewTag|PREVIEW_LINES/u);
  });

  it("Manage apps' Hub row, the way in on a wide window, wears none either", () => {
    const manage = read("../apps/ManageApps.tsx");
    const row = manage.slice(manage.indexOf("function GetApps"), manage.indexOf("function InstalledLink"));
    expect(row).not.toMatch(/PreviewTag|PREVIEW_LINES/u);
  });

  it("the Hub's sheets and its notice are drawn once, by its layout, and never by a page", () => {
    const sheets = read("./sheets.tsx");
    expect(sheets).toContain("<PreviewNoteHost />");
    expect(sheets).toContain("<RemoveSheetHost ");
    // a toast on each mounted page was spoken once per page, and the hidden one's timer cleared the notice under the one in view
    expect(sheets).toContain("<Toast ");
    const layout = read("../../screens/(app)/hub/_layout.tsx");
    expect(layout.match(/<HubSheets \/>/gu)).toHaveLength(1);
    for (const page of ["./frame.tsx", "./HubHome.tsx", "./HubPage.tsx", "./HubShelf.tsx", "./HubSource.tsx", "./HubUsage.tsx", "./HubDetail.tsx"]) {
      const code = read(page);
      expect(code, page).not.toMatch(/<(PreviewNoteHost|RemoveSheetHost|HubSheets|Toast)\b/u);
    }
  });
});
