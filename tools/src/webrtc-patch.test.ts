// The live video's last frame on resume is native, in react-native-webrtc's own view (patches/react-native-webrtc@124.0.8.patch): the view keeps a rolling last
// frame, puts it above its surface while the surface is made again, and hides it with the first new frame; the registry it fills is what sylo-keep's `lastFrame`
// reads. A rebase of the patch that drops these would bring back the white hole on a return, and nothing in JavaScript would notice, so the patch is held to them here.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const patch = readFileSync(`${ROOT}patches/react-native-webrtc@124.0.8.patch`, "utf8");
const lock = readFileSync(`${ROOT}pnpm-lock.yaml`, "utf8");
const keep = readFileSync(`${ROOT}apps/app/modules/sylo-keep/android/src/main/java/expo/modules/sylo/keep/SyloKeepModule.kt`, "utf8");

/** The part of the patch that is for one file. */
function hunk(file: string): string {
  const start = patch.indexOf(`diff --git a/android/src/main/java/com/oney/WebRTCModule/${file}`);
  if (start < 0) {
    return "";
  }
  const next = patch.indexOf("\ndiff --git ", start + 1);
  return patch.slice(start, next < 0 ? undefined : next);
}

describe("the react-native-webrtc patch", () => {
  const view = hunk("WebRTCView.java");

  it("keeps a rolling last frame in the video view, a cover above its surface, and hides the cover with the first new frame", () => {
    expect(view).toMatch(/\+.*addFrameListener\(rollingListener/);
    expect(view).toMatch(/\+.*private final ImageView cover/);
    expect(view).toMatch(/\+.*ImageView\.ScaleType\.CENTER_CROP/);
    expect(view).toMatch(/\+.*addFrameListener\(coverHider/);
    expect(view).toMatch(/\+.*getHolder\(\)\.addCallback/);
    expect(view).toMatch(/\+.*LastFrames\.put\(/);
  });

  it("takes its frame listeners out before the renderer is released, and gives each its own drawer", () => {
    // a listener added just before a release runs after it with the drawer the release let go (null) and ends the app on the render thread at the next
    // init's first frame (EglRenderer.notifyCallbacks): the listeners leave first, and none depends on the renderer's drawer
    const removal = view.indexOf("+            surfaceViewRenderer.removeFrameListener(rollingListener);");
    const release = view.indexOf("surfaceViewRenderer.release();");
    expect(removal).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(removal);
    expect(view).toMatch(/\+.*removeFrameListener\(coverHider\)/);
    expect(view).toMatch(/\+.*addFrameListener\(rollingListener, ROLLING_SCALE, listenerDrawer\)/);
    expect(view).toMatch(/\+.*addFrameListener\(coverHider, 0f, listenerDrawer\)/);
    expect(view).toMatch(/\+.*listenerDrawer = new GlRectDrawer\(\)/);
  });

  it("holds the frames in memory only, per stream, and gives them to sylo-keep as a data address", () => {
    const frames = hunk("LastFrames.java");
    expect(frames).toMatch(/\+public final class LastFrames/);
    expect(frames).toMatch(/\+.*takeJpegDataUri/);
    expect(frames).not.toMatch(/FileOutputStream|openFileOutput|getCacheDir|getExternal|File\(/);
    expect(keep).toMatch(/com\.oney\.WebRTCModule\.LastFrames/);
    expect(keep).toMatch(/takeJpegDataUri/);
  });

  it("registers the module lazily: a legacy package built it, and its libjingle, EGL context, audio module and factory, in every app start", () => {
    // ReactPackage.createNativeModules runs when the instance starts, before any JavaScript; a BaseReactPackage builds the module on its first request
    const pkg = hunk("WebRTCModulePackage.java");
    expect(pkg).toMatch(/\+public class WebRTCModulePackage extends BaseReactPackage/);
    expect(pkg).toMatch(/\+.*public NativeModule getModule\(/);
    expect(pkg).toMatch(/\+.*new ReactModuleInfo\("WebRTCModule", WebRTCModule\.class\.getName\(\), false, false, false, false\)/);
    expect(pkg).toMatch(/-public class WebRTCModulePackage implements ReactPackage/);
    expect(pkg).not.toMatch(/\+.*createNativeModules/);
  });

  it("keeps the decoder hunk it was made for", () => {
    expect(hunk("webrtcutils/H264AndSoftwareVideoDecoderFactory.java")).toMatch(/PlatformSoftwareVideoDecoderFactory/);
  });

  it("is the one the lockfile names: the hash is the patch file's own", async () => {
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(patch).digest("hex");
    expect(lock).toContain(`react-native-webrtc@124.0.8: ${hash}`);
  });
});
