/**
 * The dev lab (/lab, src/screens/lab.tsx) for a development bundle; a release build redirects home from it, as the lab itself does, and does not carry it: Metro
 * folds `__DEV__` before it collects a file's dependencies, so in a release bundle the require below is gone and the lab's sections, specimens and the glyph sets
 * it reads are not in the late chunk (about 0.4 MB of what every web visit fetched once the page had settled). The table (./screens) holds this in the lab's place.
 */
import { Redirect } from "expo-router";
import { type ComponentType, createElement } from "react";

export default function LabGate() {
  // a guarded require, the one way to keep the lab out of a release bundle (see above)
  return __DEV__ ? createElement(require("@/screens/lab").default as ComponentType) : createElement(Redirect, { href: "/" });
}
