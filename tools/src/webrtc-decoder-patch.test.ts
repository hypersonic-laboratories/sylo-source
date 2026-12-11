import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A browser task's stream offers only H.264, and react-native-webrtc's Android decoder factory offers H.264 only from a hardware MediaCodec decoder.
// A device without one it accepts (an emulator, some phones) answered with the video turned down, ICE never completed and the live view reconnected
// every 20 seconds. The patch falls back to the platform's software H.264 decoder, and a hardware one is still preferred; this holds it in place.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const FACTORY = "android/src/main/java/com/oney/WebRTCModule/webrtcutils/H264AndSoftwareVideoDecoderFactory.java";

describe("the react-native-webrtc decoder patch", () => {
  it("is listed with the other patches, for the version the lockfile holds", () => {
    expect(read("pnpm-workspace.yaml")).toContain("react-native-webrtc@124.0.8: patches/react-native-webrtc@124.0.8.patch");
    expect(read("pnpm-lock.yaml")).toMatch(/react-native-webrtc@124\.0\.8\(patch_hash=/);
  });

  it("falls back to the platform's software H.264 decoder, in the patch and in the source the Android build compiles", () => {
    const patch = read("patches/react-native-webrtc@124.0.8.patch");
    expect(patch).toContain("PlatformSoftwareVideoDecoderFactory");
    const source = read(`apps/app/node_modules/react-native-webrtc/${FACTORY}`);
    expect(source).toMatch(/new PlatformSoftwareVideoDecoderFactory\(eglContext\)/);
    // The hardware decoder is asked first, in the codec list and when a decoder is made; the software one only when it has none.
    expect(source).toMatch(
      /hardwareVideoDecoderFactory\.getSupportedCodecs\(\)[\s\S]*h264\.length == 0[\s\S]*platformSoftwareVideoDecoderFactory\.getSupportedCodecs\(\)/,
    );
    expect(source).toMatch(
      /hardwareVideoDecoderFactory\.createDecoder\(codecInfo\);\s*return decoder != null \? decoder : this\.platformSoftwareVideoDecoderFactory/,
    );
  });
});
