import { describe, expect, it } from "vitest";
import { joined, moved, type Pane, type Panel, panelsShown, placed, shown, spotOf } from "./panel-dock";

const none: Record<Pane, boolean> = { changes: false, browser: false, files: false, tasks: false, terminal: false };
const open = (...panes: Pane[]) => ({ ...none, ...Object.fromEntries(panes.map((p) => [p, true])) });
const empty = { panels: [] as readonly Panel[], layout: "rows" as const, fill: null, target: null };
const kinds = (d: { panels: readonly Panel[] }) => d.panels.map((p) => p.panes.join("+"));

describe("the side panel's panels of tabs", () => {
  it("puts what opens into one panel, the newest on show, and takes what closes out (a panel with nothing left goes)", () => {
    let dock = placed(empty, open("browser"));
    dock = placed(dock, open("browser", "terminal"));
    expect(kinds(dock)).toEqual(["browser+terminal"]);
    expect(dock.panels[0]?.active).toBe("terminal");
    dock = placed(dock, open("browser"));
    expect(kinds(dock)).toEqual(["browser"]);
    expect(dock.panels[0]?.active).toBe("browser");
    expect(placed(dock, none).panels).toEqual([]);
  });

  it("opens a kind no panel holds in the panel whose + asked, or a panel of its own from the side panel's list", () => {
    let dock = placed(empty, open("browser"));
    dock = moved(placed(dock, open("browser", "terminal")), "terminal", "bottom");
    expect(kinds(dock)).toEqual(["browser", "terminal"]);
    const bottom = dock.panels[1]?.id ?? "";
    // Files from the bottom panel's + goes into the bottom panel
    const filed = placed({ ...dock, target: bottom }, open("browser", "terminal", "files"));
    expect(kinds(filed)).toEqual(["browser", "terminal+files"]);
    // from the list: a panel of its own
    const own = placed({ ...dock, target: "new" }, open("browser", "terminal", "changes"));
    expect(kinds(own)).toEqual(["browser", "terminal", "changes"]);
  });

  it("brings a kind a panel holds forward there, wherever it was asked for (a browser tab from the bottom panel joins the browser's)", () => {
    let dock = placed(empty, open("browser"));
    dock = placed(dock, open("browser", "terminal"));
    dock = moved(dock, "terminal", "bottom");
    const browserPanel = dock.panels[0]?.id;
    // the browser is already open: it stays in its panel and comes on show there
    const asked = shown({ ...dock, target: dock.panels[1]?.id ?? null }, "browser");
    expect(placed(asked, open("browser", "terminal")).panels.find((p) => p.panes.includes("browser"))?.id).toBe(browserPanel);
  });

  it("moves the tab on show out into a panel of its own at a side, and the panel alone to the other side", () => {
    let dock = placed(empty, open("browser"));
    dock = placed(dock, open("browser", "terminal"));
    const right = moved(dock, "terminal", "right");
    expect(right.layout).toBe("columns");
    expect(kinds(right)).toEqual(["browser", "terminal"]);
    expect(spotOf(right, right.panels[1]?.id ?? "")).toBe("right");
    const top = moved(right, "terminal", "top");
    expect(top.layout).toBe("rows");
    expect(kinds(top)).toEqual(["terminal", "browser"]);
    expect(top.panels[0]).toBe(right.panels[1]);
  });

  it("brings every panel back into one, the tab on show kept", () => {
    let dock = placed(empty, open("browser"));
    dock = moved(placed(dock, open("browser", "files")), "files", "left");
    const one = joined(dock, "files");
    expect(kinds(one)).toEqual(["files+browser"]);
    expect(one.panels[0]?.active).toBe("files");
  });

  it("shows one panel alone while it fills the side panel, and lets Fill go when it is alone again", () => {
    let dock = placed(empty, open("browser"));
    dock = moved(placed(dock, open("browser", "terminal")), "terminal", "bottom");
    const filled = { ...dock, fill: dock.panels[1]?.id ?? null };
    expect(panelsShown(filled).map((p) => p.panes[0])).toEqual(["terminal"]);
    expect(placed(filled, open("terminal")).fill).toBeNull();
  });
});
