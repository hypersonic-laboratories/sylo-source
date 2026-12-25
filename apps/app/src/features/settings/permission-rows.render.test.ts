/** Settings' Notifications and Location rows say Off whenever they show: before the phone was ever asked as much as after a no. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: {}, Linking: {}, Platform: { OS: "android" } }));
vi.mock("expo-application", () => ({ applicationId: "im.sylo.app" }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => {} }));
vi.mock("@/core/server/use-pinned", () => ({ usePinned: () => false }));
vi.mock("@/features/onboarding/server/words", () => ({ SERVER_WORDS: {} }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/core/notifications/use-notifications", () => ({ useNotifications: (core?: { getSnapshot(): unknown }) => core?.getSnapshot() ?? {} }));
const location = vi.hoisted(() => ({ press: undefined as "ask" | "settings" | undefined }));
vi.mock("../chat/permission/use-location", () => ({ useLocationAccess: () => ({ press: location.press, turnOn: async () => {} }) }));
vi.mock("./parts", async () => {
  const { createElement: h } = await import("react");
  return { Row: (row: { title: string; line?: string; detail?: string }) => h("p", null, [row.title, row.line, row.detail].join(" | ")) };
});

import { LocationRow } from "./LocationRow";
import { NotificationsRow, pretendNotifications } from "./NotificationsRow";

describe("Settings' permission rows", () => {
  it("say Off before the first ask and after a no", () => {
    pretendNotifications("undetermined");
    location.press = "ask";
    expect(renderToStaticMarkup(createElement(NotificationsRow))).toBe("<p>Notifications | Tap to allow notifications | Off</p>");
    expect(renderToStaticMarkup(createElement(LocationRow))).toBe("<p>Location | Tap to allow location | Off</p>");
    pretendNotifications("denied");
    location.press = "settings";
    expect(renderToStaticMarkup(createElement(NotificationsRow))).toBe("<p>Notifications | Allow them in your phone’s settings | Off</p>");
    expect(renderToStaticMarkup(createElement(LocationRow))).toBe("<p>Location | Allow it in your phone’s settings | Off</p>");
  });
});
