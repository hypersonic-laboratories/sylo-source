// On an iPhone the native tabs' own container is painted the system background unless it is given one (react-native-screens' TabsHost,
// `nativeContainerBackgroundColor`): black in dark mode, over the Sylo sky behind every tab. The background stayed
// black on sky mode, with a visible cut by the avatar. On the sky it is clear, as the tabs' pages are.
import { describe, expect, it } from "vitest";

import { readFileSync } from "../ui/headlessChrome";

const shell = readFileSync(new URL("./NativeShell.ios.tsx", import.meta.url), "utf8");

describe("the iPhone's native tabs on the Sylo sky", () => {
  it("leave their container clear, so the sky drawn behind them shows", () => {
    expect(shell).toMatch(/theme\.sky \? \{ nativeContainerStyle: \{ backgroundColor: "transparent" \} \}/);
  });
});
