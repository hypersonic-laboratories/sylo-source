// Where "Open settings" lands for notifications: Android's page for this app's notifications, and the app's own page wherever that one is not there.
import { beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ os: "android", id: "im.sylo.app" as string | null, sendIntent: vi.fn(), openSettings: vi.fn() }));

// biome-ignore-start lint/style/useNamingConvention: React Native's own names
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return phone.os;
    },
  },
  Linking: { sendIntent: phone.sendIntent, openSettings: phone.openSettings },
}));
// biome-ignore-end lint/style/useNamingConvention: React Native's own names
vi.mock("expo-application", () => ({
  get applicationId() {
    return phone.id;
  },
}));

const { openNotificationSettings } = await import("./open-settings.ts");

beforeEach(() => {
  phone.os = "android";
  phone.id = "im.sylo.app";
  phone.sendIntent.mockReset().mockResolvedValue(undefined);
  phone.openSettings.mockReset().mockResolvedValue(undefined);
});

describe("Open settings for notifications", () => {
  it("opens Android's notification page for this build of the app, and not the app's page too", async () => {
    await openNotificationSettings();
    expect(phone.sendIntent).toHaveBeenCalledExactlyOnceWith("android.settings.APP_NOTIFICATION_SETTINGS", [
      { key: "android.provider.extra.APP_PACKAGE", value: "im.sylo.app" },
    ]);
    expect(phone.openSettings).not.toHaveBeenCalled();
  });

  it("opens the app's page on an Android phone that has no such page", async () => {
    phone.sendIntent.mockRejectedValue(new Error("Could not launch Intent"));
    await openNotificationSettings();
    expect(phone.openSettings).toHaveBeenCalledOnce();
  });

  it("opens the app's page on an iPhone, and where the build has no id", async () => {
    phone.os = "ios";
    await openNotificationSettings();
    phone.os = "android";
    phone.id = null;
    await openNotificationSettings();
    expect(phone.sendIntent).not.toHaveBeenCalled();
    expect(phone.openSettings).toHaveBeenCalledTimes(2);
  });
});
