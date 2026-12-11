/**
 * Phone calls while they are tested (release.ts `calls`): the switch, who has them live, and that every way in is greyed and opens the one Coming
 * soon sheet instead of a call's page. The ways in are read from the screens' source, as the app's other guards do: the app runs no renderer here.
 */
import { describe, expect, it } from "vitest";
import { callsMode, RELEASE } from "../../release";
import { readFileSync } from "../../ui/headlessChrome.ts";
import { callsComingSoon, callsLive, callsTurnedAway } from "./soon-state";

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the calls switch", () => {
  it("is coming soon in every build, and live only where a testing build asks", () => {
    expect(callsMode("staging", undefined)).toBe("soon");
    expect(callsMode("production", undefined)).toBe("soon");
    expect(callsMode("staging", "on")).toBe("on");
    expect(callsMode("", "on")).toBe("on");
    // never in a production build, whatever it asks
    expect(callsMode("production", "on")).toBe("soon");
    expect(callsMode("staging", "yes")).toBe("soon");
    // this test build asks for nothing
    expect(RELEASE.calls).toBe("soon");
  });

  it("has calls live for an account the edge offers them to, and coming soon for everyone else", () => {
    expect(callsLive("soon", true)).toBe(true);
    expect(callsComingSoon("soon", true)).toBe(false);
    expect(callsLive("soon", false)).toBe(false);
    expect(callsComingSoon("soon", false)).toBe(true);
    expect(callsLive("on", false)).toBe(true);
    expect(callsComingSoon("on", false)).toBe(false);
  });

  it("turns a page of calls away only once the first sync says the account has none", () => {
    // before the sync an account the edge offers calls to looks like one it doesn't: its page waits
    expect(callsTurnedAway("soon", false, false)).toBe(false);
    expect(callsTurnedAway("soon", false, true)).toBe(true);
    expect(callsTurnedAway("soon", true, true)).toBe(false);
    expect(callsTurnedAway("on", false, true)).toBe(false);
  });
});

describe("every way in to calls, while they are coming soon", () => {
  it("Settings' Phone calls row is greyed and opens the sheet, not the page", () => {
    const screen = source("../settings/SettingsScreen.tsx");
    const row = screen.slice(screen.indexOf("function PhoneCallsRow"), screen.indexOf("function SettingsList"));
    expect(row).toContain("useCallsComingSoon()");
    const soon = row.slice(row.indexOf("if (!soon)") + 1);
    const greyed = soon.slice(soon.indexOf("return (\n"));
    expect(greyed).toMatch(/<Row[^>]*\ssoon\s+onPress=\{\(\) => setSheet\(true\)\}/);
    expect(greyed).not.toContain("href=");
    expect(greyed).toContain("<CallsSoonSheet onClose={() => setSheet(false)} />");
  });

  it("the Phone calls tab is greyed, opens the sheet, and the arrows pass over it", () => {
    const side = source("../settings/shell/Sidebar.tsx");
    expect(side).toContain("useCallsComingSoon()");
    expect(side).toContain('const soon = (t: SettingsTab) => callsSoon && t.id === "phone";');
    expect(side).toContain("onPress={() => (soon(t) ? setCallsSheet(true) : go(t))}");
    expect(side).toContain("const opens = tabs.filter((t) => !soon(t));");
    expect(side.slice(side.indexOf("const onKeyDown"), side.indexOf("return ("))).not.toMatch(/\btabs\[/);
    expect(side).toContain("<CallsSoonSheet onClose={() => setCallsSheet(false)} />");
  });

  it("Autonomy's calls without asking is greyed with the sheet, and choosing a level signs no envelope", () => {
    const autonomy = source("../settings/AutonomyScreen.tsx");
    expect(autonomy).toContain("{callsLive && (level");
    expect(autonomy).toMatch(/\{callsSoon && level === "transcendence" \? \([\s\S]*?<Row[^>]*\ssoon\s+onPress=\{\(\) => setCallsSheet\(true\)\}/);
    expect(autonomy).toContain("if (callsSoon) return;");
  });

  it("a page of calls opened with no row (an address, history, a deep link) goes back to Settings with the sheet", () => {
    const layout = source("../../screens/settings/_layout.tsx");
    expect(layout).toContain('new Set(["phone", "voice-clone", "calls"])');
    expect(layout).toContain("const callsAway = useCallsTurnedAway() && page !== undefined && CALLS_PAGES.has(page);");
    const away = layout.slice(layout.indexOf("useEffect(() => {\n    if (!callsAway)"));
    expect(away).toMatch(/setCallsSheet\(true\);\s+router\.dismissTo\("\/settings" as Href\);/);
    expect(layout).toContain("{callsSheet ? <CallsSoonSheet onClose={() => setCallsSheet(false)} /> : null}");
  });

  it("a soon row stays pressable: it is greyed, but its press is never turned off", () => {
    const parts = source("../settings/parts.tsx");
    expect(parts).toContain("(soon && { color: colors.text.disabled })");
    expect(parts).toContain("(href || chevron) && !soon");
    // the press is off only for a row with nothing to do, busy or disabled: never for soon
    expect(parts).toContain("const off = !act || busy || disabled;");
  });

  it("the sheet says calls are coming soon, with OK", () => {
    const sheet = source("./CallsSoonSheet.tsx");
    expect(sheet).toContain("<DetailSheet label={CALLS_SOON.title}");
    expect(sheet).toContain("<Button label={CALLS_SOON.ok} onPress={leave} />");
    const words = source("../settings/soon.ts");
    expect(words).toContain("t`Phone calls are coming soon`");
    expect(words).toContain("t`OK`");
  });
});
