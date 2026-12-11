import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The top of every tab: the face alone at the trailing end (no gear: Settings is in the sidebar and on Chat's header), the face live from
// the one presence store and 56 across, a title at 24 in semibold, and a card's "Not now" a step under its act.
// The app's tests don't draw these, so these hold their source.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");

describe("a tab's header", () => {
  it("has no Settings gear on any platform", () => {
    expect(source("nav/TabTitle.tsx")).not.toMatch(/\/settings|gearshape/);
    expect(source("nav/TabStack.tsx")).not.toMatch(/\/settings|gearshape/);
  });

  it("draws the face live from the presence store, ringed, at 56", () => {
    const face = source("nav/TabAvatar.tsx");
    expect(face).not.toMatch(/live=\{false\}/);
    // 56 on iOS too: the system toolbar that cropped it to 40 is gone (a tab's page draws its own header)
    expect(source("nav/tab-avatar-size.ts")).toMatch(/export const TAB_AVATAR = 56;/);
    expect(face).not.toMatch(/Platform\.OS === "ios" \? 40/);
    expect(face).toMatch(/borderWidth: RING/);
    // the row is as tall as the face, so the title never moves with it
    expect(source("nav/frame-geometry.ts")).toMatch(/titleRow: 56/);
  });

  it("sets the tab title at 24 and the body at 15", () => {
    const type = source("design/typography.ts");
    // the title 0.77 of the old 30, the chat text 0.89 of the old 17
    expect(type).toMatch(/"title\.large": t\(\{ fontSize: 24, lineHeight: 30, fontWeight: "600"/);
    expect(type).toMatch(/\bbody: t\(\{ fontSize: 15, lineHeight: 22, fontWeight: "400"/);
    expect(type).toMatch(/headline: t\(\{ fontSize: 17, lineHeight: 22, fontWeight: "500"/);
  });
});

describe("a card's answers", () => {
  it("make the decline lighter and shorter than the act, in the shared Button", () => {
    const button = source("ui/Button.tsx");
    expect(button).toMatch(/act: typeScale\.button,/);
    expect(button).toMatch(/other: typeScale\["button\.quiet"\],/);
    const type = source("design/typography.ts");
    expect(type).toMatch(/\bbutton: t\(\{ fontSize: 15, lineHeight: 21, fontWeight: "600"/);
    expect(type).toMatch(/"button\.quiet": t\(\{ fontSize: 14, lineHeight: 20, fontWeight: "500"/);
    expect(button).toMatch(/CARD_OTHER_HEIGHT = 36/);
    expect(button).toMatch(/CARD_ACT_HEIGHT = 44/);
  });

  it("draw every card's pair with card-size buttons, the decline the act's equal in size, through the one Decline face", () => {
    const parts = source("features/chat/cards/parts.tsx");
    // the act is a card-size button; the decline is the one Decline face: beside the act, the same face in the quiet fill
    expect(parts).toMatch(/export function Decline/);
    expect(parts).toMatch(/<Button size="card" variant=\{variant\} label=\{label\}[^>]*even=\{hug\}/);
    expect(parts).toMatch(/variant="secondary"\s*\/\/[^\n]*\n|variant="secondary"/);
    const onboarding = source("features/chat/onboarding/OnboardingCards.tsx");
    expect(onboarding).toMatch(/<Decline label=\{notNowLabel\(\)\}/);
    expect(onboarding).not.toMatch(/variant="ghost"/);
  });
});

describe("the same rule in sheets and dialogs", () => {
  it("has one shared decline, small and light, pressed at 44 on every platform", () => {
    const button = source("ui/Button.tsx");
    expect(button).toMatch(/export function DeclineButton/);
    expect(button).toMatch(/variant="ghost" size="card" block=\{false\} haptic=\{null\}/);
    expect(button).toMatch(/reach: \{ paddingVertical: \(CARD_ACT_HEIGHT - CARD_OTHER_HEIGHT\) \/ 2, marginVertical:/);
  });

  it("uses it for every sheet's and dialog's Cancel and Not now", () => {
    for (const path of [
      "features/onboarding/connect/ConnectSheet.tsx",
      "features/settings/ChannelSheet.tsx",
      "features/settings/LogOutScreen.tsx",
      "features/settings/DisconnectScreen.tsx",
      "features/voice/words/CustomWordSheet.tsx",
      "features/routines/RoutineSheet.tsx",
      "features/mepedia/ArticleScreen.tsx",
      "features/chat/ui/ConfirmLink.tsx",
    ]) {
      expect(source(path), path).toMatch(/<DeclineButton /);
      expect(source(path), path).not.toMatch(/variant="secondary"\s+label="(Cancel|Not now|Keep it)"/);
    }
  });

  it("caps a dock card at 480 and an act at 260, so a desktop never stretches them (a card on the thread takes the bubble's cap)", () => {
    expect(source("features/chat/cards/size.ts")).toMatch(/CARD_MAX = 480/);
    expect(source("features/chat/cards/size.ts")).toMatch(/ACT_MAX = 260/);
    expect(source("features/routines/RoutineDock.tsx")).toMatch(/maxWidth: CARD_MAX/);
    expect(source("features/chat/cards/parts.tsx")).toMatch(/maxWidth: ACT_MAX/);
  });
});

describe("the tab face", () => {
  it("follows Appearance's Avatar size, 56 at the default", () => {
    const face = source("nav/TabAvatar.tsx");
    expect(source("nav/tab-avatar-size.ts")).toMatch(/small: 36, medium: 44, large: 52, xlarge: 56/);
    expect(face).toMatch(/useLook\(\(s\) => s\.avatarSize\);\s+const pt = tabAvatarPt\(size/);
  });

  it("plays on its own surface on Android, with the circle as a mask, and rests between breaths", () => {
    expect(source("presence/media/FilmedCreature.tsx")).toMatch(/surfaceType=\{onSurface \? "surfaceView" : "textureView"\}/);
    expect(source("presence/media/surface.ts")).toMatch(/BREATH_MS = 6000/);
    expect(source("nav/TabAvatar.tsx")).toMatch(/<CornerMask /);
    // a tab's top on a phone is Chat's own header (nav/TabHeader.tsx), whose bust plays on its own surface clipped round and rests between breaths
    const header = source("nav/TabHeader.tsx");
    expect(header).not.toMatch(/<TabAvatar\b/);
    expect(source("features/chat/ChatHeader.tsx")).toMatch(/<RoundSurfaceVideoProvider value>\s*<RestingIdleProvider value>\s*<Bust/);
  });
});

// The face shrank and lost its pill on every tab but Chat. Every tab's top on a phone, and the Hub's home, is Chat's header: the bust at the
// size Appearance gives Chat's, in its glass circle where Liquid Glass draws, over the name pill, which says what Chat's says.
describe("a tab's header on a phone", () => {
  it("is Chat's header, with the main chat's words in its pill", () => {
    const header = source("nav/TabHeader.tsx");
    expect(header).toMatch(/<ChatHeader\b/);
    expect(header).toMatch(/const \{ status, taskOf, working \} = useMainHeaderLine\(\);/);
    expect(header).toMatch(/veil=\{false\}/);
    // the main chat tells its words; a side chat keeps its own
    expect(source("app/(app)/chat/index.tsx")).toMatch(/if \(side === null\) tellMainHeader\(\{ status, taskOf, working: turnAtWork \}\);/);
  });

  it("puts the page's title under the room that header takes, measured once drawn", () => {
    expect(source("nav/TabTitle.tsx")).toMatch(/<View style=\{\{ height: head \}\} \/>/);
    expect(tabHeader()).toMatch(/onLayout=\{\(e\) => tellTabHead\(e\.nativeEvent\.layout\.height, insets\.top\)\}/);
    expect(source("features/mepedia/tab/TabView.tsx")).toMatch(/const headRow = useTabHeadRoom\(\);/);
    expect(source("features/hub/HubHome.tsx")).toMatch(/chatHead=\{chatTop \? <TabHeaderRow trailing=/);
  });
});

function tabHeader(): string {
  return source("nav/TabHeader.tsx");
}
