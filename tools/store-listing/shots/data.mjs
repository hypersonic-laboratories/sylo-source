// Paths and copy the screenshot template reads. The copy comes from ../listing.json, the one source both stores share.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export const SRC = `${here}assets`;
export const BA = `${SRC}/fonts`;
export const RAW = `${SRC}/screens`;
const listing = JSON.parse(fs.readFileSync(new URL("../listing.json", import.meta.url), "utf8"));
const frames = listing.screenshots.frames;

export const ORDER_R3 = [0, 1, 2, 5, 3, 6, 4, 7, 8];
export const HEADS = { R3: frames.map((f) => f.headline) };
export const SUBS_R3 = frames.map((f) => f.subline);
export const FRAMES = { ios: listing.screenshots.ios, play: listing.screenshots.play };

// The template still carries the earlier concept rounds' constants; only R3 is rendered.
export const SUBS = [],
  SUBS_F = [],
  ORDER_F = [],
  ORDER_R2 = [],
  SUBS_R2 = [];
// The Mepedia frame's phone screen (header and tab bar) is a capture of the app; its graph and fact card are drawn over it.
export const SCREENS = ["chat-home", "mepedia-graph"];
export const BLOCK = [
  { bg: "#2F7EC0", fg: "#fff", sub: "rgba(255,255,255,.9)", deco: "rgba(255,255,255,.16)", pet: "hedgehog" },
  { bg: "#E8B7E2", fg: "#111217", sub: "rgba(17,18,23,.72)", deco: "rgba(255,255,255,.34)", pet: "owl" },
  { bg: "#E5603E", fg: "#fff", sub: "rgba(255,255,255,.92)", deco: "rgba(255,255,255,.17)", pet: "fox" },
  { bg: "#3FB67F", fg: "#07281a", sub: "rgba(7,40,26,.78)", deco: "rgba(255,255,255,.26)", pet: "bear" },
  { bg: "#FFF1DC", fg: "#111217", sub: "rgba(17,18,23,.7)", deco: "rgba(232,183,226,.45)", pet: "all" },
  { bg: "#BFDDF3", fg: "#0d2a40", sub: "rgba(13,42,64,.76)", deco: "rgba(255,255,255,.4)", pet: "penguin" },
  { bg: "#F6B7A3", fg: "#3a1408", sub: "rgba(58,20,8,.78)", deco: "rgba(255,255,255,.34)", pet: "bunny" },
  { bg: "#BFEAD4", fg: "#0b2a1c", sub: "rgba(11,42,28,.76)", deco: "rgba(255,255,255,.4)", pet: "hedgehog" },
];
export const ANIMALS = ["hedgehog", "fox", "bunny", "bear", "penguin", "owl"];
