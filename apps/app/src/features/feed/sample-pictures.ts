/**
 * The sample-data build's pictures: the files in `assets/feed-samples`, put in the picture store (./media-store.ts) under the ids the sample
 * posts name (./sample-store.ts). Imported by the sample feed alone, so a signed-in build never holds them. Metro needs every path written out.
 */
import { seed, seedState } from "./media-store";
import { type SamplePicture, samplePictureId } from "./sample-store";

const FILES: Record<SamplePicture, number> = {
  rails: require("@/assets/feed-samples/rails.webp"),
  galaxy: require("@/assets/feed-samples/galaxy.webp"),
  harbour: require("@/assets/feed-samples/harbour.webp"),
  bank: require("@/assets/feed-samples/bank.webp"),
  chart: require("@/assets/feed-samples/chart.webp"),
  forest: require("@/assets/feed-samples/forest.webp"),
};

/** How the sample pictures stand: all there, all still coming (they arrive after a few seconds), or one of the four-picture post's gone. */
export type SamplePictureMode = "ready" | "coming" | "gone";

const COMING_MS = 5_000;
let coming: ReturnType<typeof setTimeout> | undefined;

export function seedSamplePictures(mode: SamplePictureMode = "ready"): void {
  clearTimeout(coming);
  const all = () => {
    for (const [name, file] of Object.entries(FILES)) seed(samplePictureId(name as SamplePicture), file);
  };
  if (mode === "coming") {
    for (const name of Object.keys(FILES)) seedState(samplePictureId(name as SamplePicture), { status: "loading" });
    coming = setTimeout(all, COMING_MS);
    return;
  }
  all();
  // `gone` is final: the four-picture post closes up to three, and the telescope post, which held only the galaxy, is drawn with its icon alone
  if (mode === "gone") {
    seedState(samplePictureId("chart"), { status: "gone" });
    seedState(samplePictureId("galaxy"), { status: "gone" });
  }
}
