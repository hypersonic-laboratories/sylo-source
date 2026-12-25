// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The Keys step watches src/core's report of the device being made (core/device/making.ts) and never changes how or when a device is made,
// what is posted or what is kept. These hold the line in the app's source where a node test can't render: the report is told after each step
// of the device code and read back by none of it; the screen reads the report, the custody seen and the chat's own retry, nothing else of
// the core; the bridge only hears it; the stand-ins stay in the sample-data build; and the screen says nothing that isn't real.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

describe("the report of the device being made", () => {
  it("holds no device and reaches nothing: types, an id's encoding, and its own listeners", () => {
    const making = code("core/device/making.ts");
    const imports = [...making.matchAll(/^import (type )?.*? from "([^"]+)";/gm)].map((m) => `${m[1] ?? ""}${m[2]}`);
    expect(imports).toEqual(["@sylo/protocol/base64url", "type ./app-device.ts", "type ./enroll.ts"]);
    expect(making).not.toMatch(/fetch|store\.|AppDevice|\.open\(|\.enroll\(|keep\(/);
    // every listener is called quietly, and every read of a device's custody too
    expect(making).toMatch(/for \(const listener of \[\.\.\.this\.#listeners\]\) \{\s*this\.#quietly\(\(\) => dropped\(listener\(next\)\)\);/);
    // nothing a listener returns is waited on: no await anywhere in the report
    expect(making).not.toMatch(/\bawait\b|\basync\b/);
    expect(making).toMatch(/#quietly\(run: \(\) => void\): void \{\s*try \{\s*run\(\);\s*\} catch \{\s*\}/);
    expect(making).toMatch(/this\.#quietly\(\(\) => \{\s*custody = device\?\.custody\(\);\s*\}\);/);
  });

  it("is told by this device after each step's own work, its result returned untouched", () => {
    const device = code("core/device/this-device.ts");
    expect(device).toMatch(
      /const since = making\.enrolling\(\);\s*let sent: AppDevice \| undefined;\s*const result = await enroll\(backendToken, \(device\) => \{\s*sent = device;\s*\}\);\s*const told = sent;\s*making\.enrolled\(result, since, told === undefined \? undefined : \{ id: told\.id, custody: \(\) => told\.custody\(\) \}\);\s*return result;/,
    );
    expect(device).toContain("enroll: (backendToken) => inTurn(() => enrollTold(backendToken)),");
    // the device sent is only heard: the same device is sent as before, once its record says under which session
    expect(device).toMatch(
      /const send = async \(enrolling: AppDevice\): Promise<EnrollResult> => \{\s*sending\(enrolling\);[\s\S]*?await enrolling\.setSentUnder\(sid\)[\s\S]*?await enrollDevice\(\{ origin: apiOrigin, backendToken, device: enrolling, platform \}\)/,
    );
    // a join is told once its device is kept and is the current one, as the words' join or another device's (a pairing)
    expect(device).toMatch(
      /const kept = await joining\.keep\(\);\s*await current\.replace\(kept\);\s*making\.joined\(\{ id: kept\.id, custody: \(\) => kept\.custody\(\) \}, how\);/,
    );
    expect(device).toContain('joined: (joining) => keepJoined(joining, "pair"),');
    expect(device).toMatch(/join: \(input\) => \{\s*making\.joining\(\);\s*return AppDevice\.join\(store, environment, input\);\s*\},/);
    // nothing in the device code reads the report back
    expect(device.match(/\bmaking\.(?!ts\b)\w+/g)?.sort()).toEqual([
      "making.enrolled",
      "making.enrolling",
      "making.joined",
      "making.joining",
      "making.keysMade",
    ]);
  });

  it("hears a new device's time from AppDevice after it is made and kept, a copy of its id, anything it throws dropped", () => {
    const device = code("core/device/app-device.ts");
    expect(device).toMatch(
      /const started = Date\.now\(\);\s*const made = keys === undefined \? await AppDevice\.#makeDev\(crypto, home\) : await AppDevice\.#makePlatform\(crypto, keys, home\);\s*tellMade\(options\.onMade, made\.id, Date\.now\(\) - started\);\s*return made;/,
    );
    expect(device).toMatch(/function tellMade\([^)]*\): void \{\s*try \{\s*onMade\?\.\(\{ id: id\.slice\(\), ms \}\);\s*\} catch \{\s*\}\s*\}/);
    // told in one place, by AppDevice.open alone
    expect(device.match(/onMade\?\.\(/g)).toHaveLength(1);
    expect(device.match(/options\.onMade/g)).toHaveLength(1);
  });
});

describe("the Keys step", () => {
  it("reads only the report, the custody seen and the chat's retry, and opens its stand-ins only in a dev build on sample data", () => {
    const route = code("screens/(onboarding)/keys.tsx");
    expect(route).toContain("export default MOCK ? SampleKeys : LiveKeys;");
    const core = [...route.matchAll(/from "@\/core\/([^"]+)"/g)].map((m) => m[1]);
    expect(core.sort()).toEqual(["device/custody-state", "device/making"]);
    expect(route).toMatch(
      /const LIVE_SOURCE: KeysSource = \{\s*making: deviceMaking,\s*custody: \(\) => deviceCustodyState\(\)\?\.custody,\s*watch: \(listener\) => watchDeviceMaking\(\(\) => listener\(\)\),\s*kept: \(\) => useOnboarding\.getState\(\)\.keys,\s*onAccount: \(\) => useSession\.getState\(\)\.standing === "on",\s*canRetry: \(\) => useSession\.getState\(\)\.chat !== undefined,\s*retry: \(\) => \{\s*const chat = useSession\.getState\(\)\.chat;\s*if \(chat === undefined\) return false;\s*chat\.retryNow\(\);\s*return true;\s*\},\s*\};/,
    );
    expect(route).toContain(
      'const samples = __DEV__ ? (require("@/features/onboarding/keys/sample") as typeof import("@/features/onboarding/keys/sample")) : undefined;',
    );
    expect(route).toContain("if (samples?.isKeysDevState(state)) return <SampleLiveKeys made={() => samples.sampleKeysSource(state)} rm={params.rm} />;");
    // the walk decides where it goes on to, once
    expect(route).toMatch(/if \(left\.current\) return;\s*left\.current = true;\s*router\.replace\(STEP_ROUTE\[leftKeys\(\)\] as Href\);/);
    expect(route).toContain('useOnward(["meet", "ready"]);');
    // read again when a chat to retry with comes or goes: Try again is never a dead button
    expect(route).toMatch(
      /const hasChat = useSession\(\(s\) => s\.chat !== undefined\);\s*useEffect\(\(\) => \{\s*flow\.start\(\);\s*\}, \[flow, standing, hasChat\]\);/,
    );
    // the layout lets the stand-ins through only under __DEV__ && MOCK
    expect(code("screens/(onboarding)/_layout.tsx")).toMatch(
      /__DEV__ && MOCK && typeof state === "string" && \(SAMPLE_DEV_STATE_PAGES\.has\(page \?\? ""\) \|\| \(page === "keys" && keys\?\.isKeysDevState\(state\) === true\)\)/,
    );
    expect(code("screens/(onboarding)/_layout.tsx")).toContain('<Stack.Screen name="keys" options={{ gestureEnabled: MOCK }} />');
  });

  it("is heard by the bridge, which only marks it due: the walk reads the record", () => {
    expect(code("session/owner.ts")).toContain("useEffect(() => watchDeviceMaking(heardDeviceMaking), []);");
    const store = code("state/onboarding.ts");
    expect(store).toMatch(
      /export function heardDeviceMaking\(making: DeviceMaking\) \{\s*const s = useOnboarding\.getState\(\);\s*if \(making\.kind === "made" && \(making\.how !== "start" \|\| !s\.recoveryAnswered\)\) s\.set\(\{ keys: \{ at: making\.at, how: making\.how \} \}\);\s*else if \(making\.kind === "failed" && !s\.recoveryAnswered\) s\.set\(\{ keys: \{ at: s\.keys\?\.at \?\? null, how: s\.keys\?\.how \?\? "start" \} \}\);\s*\}/,
    );
    expect(store).toContain("recoveryAnswered: true, keys: null");
    expect(store).toMatch(
      /export function leftKeys\(\): OnboardingStep \{\s*useOnboarding\.getState\(\)\.set\(\{ keys: null \}\);\s*return useOnboarding\.getState\(\)\.advance\("keys"\);\s*\}/,
    );
  });

  it("forges on the report, never on a hold or a timer standing in for it, and is a progress bar to assistive tech", () => {
    const screen = code("features/onboarding/keys/Keys.tsx");
    // no hold button pretending to make anything, no prototype qualifier, no passkey, no way back
    expect(screen).not.toMatch(/ForgeButton|createKeys|Prototype keys|"[^"\n]*[Pp]asskey[^"\n]*"|`[^`]*[Pp]asskey[^`]*`|LocalAuthentication|onBack=/);
    // the fuse waits on the ring and the report alike
    expect(screen).toMatch(/if \(phase !== "forge" \|\| !closed \|\| truth\.kind !== "made" \|\| fusing\) return;/);
    // the bar's value is the status, the heading where there's none, and "Not started" before the forge: never a making it doesn't report
    expect(screen).toContain('const forgeValue = phase === "done" ? heading.title : (status ?? (phase === "explain" ? t`Not started` : heading.title));');
    expect(screen).toContain('accessibilityRole="progressbar"');
    // the web reads aria- props, not accessibilityValue's text: the bar's value and busy reach it too
    expect(screen).toContain("aria-valuetext={forgeValue}");
    expect(screen).toContain("aria-busy={forgeBusy}");
    // the shimmer's slices are hidden, and its words read once
    expect(screen).toMatch(
      /<View aria-hidden>\s*<ShimmerText text=\{status\}[^>]*\/>\s*<\/View>\s*<Text variant="subheadline" style=\{styles\.spoken\}>\s*\{status\}/,
    );
    expect(screen).toMatch(/announce\(status \?\? heading\.title, \{ assertive: truth\.kind === "failed", shownIn: "live-region" \}\)/);
    // Try again only where the flow says the core can be asked, and not again while it is
    expect(screen).toContain(
      "{truth.canRetry ? <Button label={t`Try again`} loading={view.retried} disabled={view.retried} onPress={() => flow.retry()} /> : null}",
    );
    expect(screen).toContain("<Stack.Screen options={{ gestureEnabled: false }} />");
  });
});
