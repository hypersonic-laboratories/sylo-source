// The phone's last frame of a live video (core/browser/last-frames.ts), read from the native keeper module (modules/sylo-keep): on Android the frame the patched
// video view kept, taken as a data address. Null on the web, on iOS, and in a build from before the module or the patch.
import { SyloKeep } from "../../modules/sylo-keep/index.ts";

export function readLastFrame(streamUrl: string): Promise<string | null> {
  if (SyloKeep === null || typeof SyloKeep.lastFrame !== "function") {
    return Promise.resolve(null);
  }
  return SyloKeep.lastFrame(streamUrl).then(
    (uri) => uri,
    () => null,
  );
}
