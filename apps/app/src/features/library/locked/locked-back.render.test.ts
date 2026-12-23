// Back inside Locked: Android's key goes up a folder and out of Trash as the button at the top does, and leaves only from Locked's top. A password sheet that closes after
// the person went to another tab takes nobody back. The real screen on a headless root, with the navigator, the sheets and the rows as stand-ins the test presses.
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hookRoot } from "@/fx/test-hook-root";

const seen = vi.hoisted(() => ({
  os: "android",
  back: [] as (() => boolean)[],
  went: [] as string[],
  focused: true,
  navigation: {} as Record<string, () => void>,
  title: "",
  rows: {} as Record<string, () => void>,
  password: undefined as (() => void) | undefined,
}));

const passthrough = (props: { children?: unknown }) => props.children ?? null;

vi.mock("@/i18n/updates", () => ({ useActiveLocale: () => "en", useLanguageUpdates: () => {} }));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
  Platform: {
    get OS() {
      return seen.os;
    },
  },
  BackHandler: {
    addEventListener: (_event: string, run: () => boolean) => {
      seen.back.push(run);
      return { remove: () => void (seen.back = seen.back.filter((each) => each !== run)) };
    },
  },
  ScrollView: passthrough,
  View: passthrough,
  StyleSheet: { create: <T>(styles: T) => styles },
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const navigation = {
  addListener: (event: string, run: () => void) => {
    seen.navigation[event] = run;
    return () => undefined;
  },
  getState: () => ({ index: 1 }),
  goBack: () => void seen.went.push("back"),
  isFocused: () => seen.focused,
};
vi.mock("expo-router", () => ({
  router: { push: () => undefined, replace: () => undefined },
  useNavigation: () => navigation,
  useFocusEffect: () => undefined,
}));
vi.mock("@/core/device/secure-screen", () => ({ useBackgrounded: () => false, useSecureScreen: () => undefined }));
vi.mock("@/design", () => ({
  radius: { tile: 14 },
  layout: { gutter: { compact: 16 }, hit: 44 },
  useTheme: () => ({ colors: new Proxy({}, { get: () => new Proxy({}, { get: () => "#000" }) }) }),
}));
vi.mock("@/nav/frame", () => ({ PageFrame: passthrough }));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: () => 0 }));
vi.mock("@/nav/TabTitle", () => ({
  TabTitle: ({ title }: { title: string }) => {
    seen.title = title;
    return null;
  },
}));
vi.mock("@/ui", () => ({
  Text: passthrough,
  Button: () => null,
  DetailSheet: () => null,
  PressableScale: ({ accessibilityLabel, onPress }: { accessibilityLabel: string; onPress: () => void }) => {
    seen.rows[accessibilityLabel] = onPress;
    return null;
  },
}));
vi.mock("../add-menu", () => ({ addMenu: () => ({ label: "Add", hint: "", items: [] }) }));
vi.mock("../DriveFolders", () => ({
  Glyph: () => null,
  BackButton: () => null,
  PathLine: () => null,
  FolderRow: ({ folder, onPress }: { folder: { name: string }; onPress: () => void }) => {
    seen.rows[folder.name] = onPress;
    return null;
  },
}));
vi.mock("../DriveSheets", () => ({ ForeverSheet: () => null, NameSheet: () => null }));
vi.mock("../Face", () => ({ faceCorner: () => 10 }));
vi.mock("../pick-files", () => ({ pickFiles: async () => [], pickPhotos: async () => [], CAN_PICK_PHOTOS: false }));
vi.mock("./LockedParts", () => ({
  PasswordOpenSheet: ({ onDismiss }: { onDismiss: () => void }) => {
    seen.password = onDismiss;
    return null;
  },
  PasswordSettingsSheet: () => null,
  SetupSheet: () => null,
}));
vi.mock("./LockedViewer", () => ({ LockedViewer: () => null }));
vi.mock("./download-locked", () => ({ canDownload: () => false, downloadLocked: async () => undefined }));
vi.mock("./upload-into-locked", () => ({ uploadIntoLocked: async () => ({ ok: true }) }));

let root: ReturnType<typeof hookRoot>;

/** Android's Back as the activity delivers it: the newest listener first; true when one of ours answered. */
const pressBack = () => {
  const answered = [...seen.back].reverse().some((run) => run());
  root.flush();
  return answered;
};
const press = (row: string) => {
  seen.rows[row]?.();
  root.flush();
};

async function mount(options: { check?: boolean; password?: string } = {}) {
  vi.resetModules();
  const store = await import("./locked-store");
  const { sampleWorld } = await import("./sample-world");
  const { LockedScreen } = await import("./LockedScreen");
  store.setLockedWorld(sampleWorld(options));
  root.render(createElement(LockedScreen));
  return store;
}

async function opened() {
  const store = await mount();
  await vi.waitFor(() => expect(store.lockSession().phase).toBe("open"));
  root.flush();
  return store;
}

beforeEach(() => {
  Object.assign(seen, { os: "android", back: [], went: [], focused: true, navigation: {}, title: "", rows: {}, password: undefined });
  root = hookRoot();
});
afterEach(() => root.unmount());

describe("Android's Back inside Locked", () => {
  it("goes up from a folder, and is the navigator's at the top", async () => {
    await opened();
    expect(seen.back).toHaveLength(0);
    press("Taxes 2025");
    expect(seen.title).toBe("Taxes 2025");
    expect(pressBack()).toBe(true);
    expect(seen.title).toBe("Locked folder");
    expect(pressBack()).toBe(false);
    expect(seen.went).toEqual([]);
  });

  it("goes out of Trash to Locked", async () => {
    await opened();
    press("Trash");
    expect(seen.title).toBe("Trash");
    expect(pressBack()).toBe(true);
    expect(seen.title).toBe("Locked folder");
  });

  it("is let go once Locked closes, and never held off Android", async () => {
    const store = await opened();
    press("Taxes 2025");
    expect(seen.back).toHaveLength(1);
    store.lockSession().relock();
    root.flush();
    expect(seen.back).toHaveLength(0);
    root.unmount();
    seen.os = "ios";
    root = hookRoot();
    await opened();
    press("Taxes 2025");
    expect(seen.back).toHaveLength(0);
  });
});

describe("the check, once the person went to another tab", () => {
  it("is not asked again until they come back", async () => {
    const store = await mount();
    await vi.waitFor(() => expect(store.lockSession().phase).toBe("open"));
    root.flush();
    seen.focused = false;
    seen.navigation.blur?.();
    root.flush();
    await new Promise((done) => setTimeout(done, 0));
    expect(store.lockSession().phase).toBe("closed");
    seen.focused = true;
    seen.navigation.focus?.();
    root.flush();
    await vi.waitFor(() => expect(store.lockSession().phase).toBe("open"));
  });
});

describe("the password asked for on arrival, closed without opening", () => {
  it("takes the person back while Locked is in front", async () => {
    await mount({ check: false, password: "correct horse" });
    seen.password?.();
    expect(seen.went).toEqual(["back"]);
  });

  it("takes nobody back once they went to another tab, and is not left standing over it", async () => {
    await mount({ check: false, password: "correct horse" });
    const closing = seen.password;
    seen.focused = false;
    seen.password = undefined;
    seen.navigation.blur?.();
    root.flush();
    expect(seen.password).toBeUndefined();
    closing?.();
    expect(seen.went).toEqual([]);
  });
});
