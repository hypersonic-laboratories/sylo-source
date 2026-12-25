// Select on Android starts on the held word through the native module (modules/sylo-select), not through a second hold: the pieces that make
// that so are in the source, read here, because the system's selection can only be seen on a phone (the emulator recording is in the PR).
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

const words = read("./SelectableWords.tsx");
const done = read("./SelectingDone.tsx");
const composer = read("./Composer.tsx");
const kotlin = read("../../../modules/sylo-select/android/src/main/java/expo/modules/sylo/select/SyloSelectModule.kt");

describe("Android's Select starts on the held word", () => {
  it("reaches the native module with the point of the hold, and the handles in the highlight colour", () => {
    const android = words.slice(words.indexOf("function NativeWords"), words.indexOf("function FieldWords"));
    expect(android).toMatch(/native\.startSelection\(tag, point\?\.x \?\? -1, point\?\.y \?\? -1, argbOf\(handles\)\)/);
    expect(words).toMatch(/Platform\.OS === "android" && SyloSelect\) return <NativeWords/);
    expect(words).toMatch(/handles=\{colors\.accent\.solid\}/);
    // the point follows the bubble if the list moved it between the hold and the words being drawn
    expect(android).toMatch(/pointNow\(at, from, \{ x, y \}\)/);
  });

  it("ends Select when the system's toolbar ends", () => {
    expect(words).toMatch(/addListener\("onSelectionEnd"/);
    expect(kotlin).toMatch(/onDestroyActionMode[\s\S]*sendEvent\("onSelectionEnd"/);
  });

  it("is the system's own selection: a hold replayed on the word's TextView, handles tinted, nothing of its own drawn", () => {
    expect(kotlin).toMatch(/Name\("SyloSelect"\)/);
    expect(kotlin).toMatch(/AsyncFunction\("startSelection"\)[\s\S]*runOnQueue\(Queues\.MAIN\)/);
    expect(kotlin).toMatch(/MotionEvent\.ACTION_DOWN[\s\S]*performLongClick\(\)[\s\S]*MotionEvent\.ACTION_UP/);
    expect(kotlin).toMatch(/setTextSelectHandleLeft[\s\S]*setTextSelectHandleRight[\s\S]*setTextSelectHandle\(/);
    expect(kotlin).not.toMatch(/startActionMode/);
  });

  it("has Reply beside Done everywhere but on Android, for the words selected as the press begins", () => {
    expect(done).toMatch(/reply && Platform\.OS !== "android" \?/);
    expect(done).toMatch(/onPressIn=\{\(\) => \{\s*selected\.current = selectedWords\(\);/);
    expect(done).toMatch(/selected\.current \?\? selectedWords\(\)[\s\S]*setSelecting\(null\);\s*reply\(words\)/);
    // the iPhone's field has a selection of its own, which it reads out for it
    expect(words).toMatch(/onSelectionChange/);
    expect(words).toMatch(/offerSelected\(/);
  });

  it("is linked into the Android build", () => {
    const config = JSON.parse(read("../../../modules/sylo-select/expo-module.config.json")) as { platforms: string[]; android: { modules: string[] } };
    expect(config.platforms).toEqual(["android"]);
    expect(config.android.modules).toEqual(["expo.modules.sylo.select.SyloSelectModule"]);
    expect(kotlin).toMatch(/^package expo\.modules\.sylo\.select$/m);
  });

  it("only a binary without the module asks for a touch and hold", () => {
    expect(done).toMatch(/Platform\.OS === "android" && !SyloSelect/);
  });
});

describe("the Done bar", () => {
  it("is the composer's own capsule, so nothing is covered and nothing moves", () => {
    expect(composer).toMatch(/\{selecting \? <SelectingDone \/> : null\}/);
    expect(composer).toMatch(/selecting \? styles\.unseen : null/);
    expect(done).toMatch(/over: \{ position: "absolute"/);
    for (const transcript of [read("./Transcript.tsx"), read("./Transcript.web.tsx")]) expect(transcript).not.toMatch(/SelectingDone/);
  });
});

describe("ending Select", () => {
  it("on Android a touch anywhere in the chat but the selected words ends it, and Back ends it before it leaves the app", () => {
    expect(read("./Transcript.tsx")).toMatch(/onTouchStart=\{\s*Platform\.OS === "android" \? .*touchesOutsideSelection/);
    expect(read("./SelectableWords.tsx")).toMatch(/target !== selectedTag/);
    // Back (and the web's Escape) end it from one hook, the one Chat's screen and a coding session's thread both use for the store their rows read
    expect(read("./use-selecting-ends.ts")).toMatch(/hardwareBackPress[\s\S]{0,80}setSelecting\(null\)/);
    expect(read("../../app/(app)/chat/index.tsx")).toContain("useSelectingEnds(");
    expect(read("../../apps/code/thread/ThreadView.tsx")).toContain("useSelectingEnds(store)");
  });
});
