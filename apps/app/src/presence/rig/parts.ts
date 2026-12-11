/**
 * The animals' geometry, shared by both renderers: the drawn rig (AvatarSvg.tsx, the web) and the plush
 * one (Avatar.native.tsx). Everything is in the rig's 200-unit box.
 *
 *   partsFor(speciesArt('hedgehog'))   // the plush parts, back to front, each in its rig layer
 *   spineField(…)                      // a row of teardrop spines (SVG path data)
 *
 * A plush part is one furry piece the plush shader lights on its own (body, belly, head, an ear, the
 * face's mask, a sleeve, a paw, a row of spines): its outline (one or more shapes, joined), its colour,
 * how long its fringe is, and the texture size its form is baked at. Faces (eyes, nose, mouth), paw
 * pads and props stay vector, drawn over the parts.
 */
import { type SpeciesArt, shade } from "./species";

/** A repeatable wobble in [-1, 1] (the same spines every frame and every launch). */
export function jitter(i: number, k: number): number {
  const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return (v - Math.floor(v)) * 2 - 1;
}
export const fx = (n: number) => n.toFixed(1);

/**
 * Pointed spines standing out of an ellipse from angle a0 to a1 (deg, clockwise from +x): `n` of them,
 * about `len` long and `half` degrees wide at the root, each leaning `lean` degrees down its side (a
 * hedgehog's spines lie back), with a little wobble in length and place so the coat reads as fur.
 */
export function spineField(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  a0: number,
  a1: number,
  n: number,
  len: number,
  half: number,
  lean: number,
  seed: number,
): string {
  const at = (deg: number, out: number) => {
    const a = (deg * Math.PI) / 180;
    return [cx + (rx + out) * Math.cos(a), cy + (ry + out) * Math.sin(a)];
  };
  let d = "";
  for (let i = 0; i < n; i++) {
    const deg = a0 + ((a1 - a0) * (i + 0.5 + jitter(i, seed) * 0.3)) / n;
    const side = Math.cos((deg * Math.PI) / 180) >= 0 ? 1 : -1;
    const tilt = lean * side;
    const L = len * (0.82 + 0.24 * jitter(i, seed + 7));
    const w = half * (0.85 + 0.25 * jitter(i, seed + 3));
    const [b1x, b1y] = at(deg - w * 0.5, -5);
    const [b2x, b2y] = at(deg + w * 0.5, -5);
    const [tx, ty] = at(deg + tilt, L);
    // a teardrop: it swells past its root's width before it narrows to the point
    const [c1x, c1y] = at(deg - w * 0.95 + tilt * 0.35, L * 0.36);
    const [c2x, c2y] = at(deg + w * 0.95 + tilt * 0.35, L * 0.36);
    d += `M${fx(b1x)} ${fx(b1y)} C${fx(c1x)} ${fx(c1y)} ${fx(c1x)} ${fx(c1y)} ${fx(tx)} ${fx(ty)} C${fx(c2x)} ${fx(c2y)} ${fx(c2x)} ${fx(c2y)} ${fx(b2x)} ${fx(b2y)} Z `;
  }
  return d;
}

/** An ellipse as path data (optionally turned `rot` degrees about `pivot`, default its centre). */
export function ellipse(cx: number, cy: number, rx: number, ry: number, rot = 0, pivot?: [number, number]): string {
  const [px, py] = pivot ?? [cx, cy];
  const a = (rot * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const steps = 48;
  let d = "";
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const x = cx + rx * Math.cos(t) - px;
    const y = cy + ry * Math.sin(t) - py;
    d += `${i ? "L" : "M"}${fx(px + x * ca - y * sa)} ${fx(py + x * sa + y * ca)} `;
  }
  return `${d}Z`;
}

function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x + r} ${y} H${x + w - r} A${r} ${r} 0 0 1 ${x + w} ${y + r} V${y + h - r} A${r} ${r} 0 0 1 ${x + w - r} ${y + h} H${x + r} A${r} ${r} 0 0 1 ${x} ${y + h - r} V${y + r} A${r} ${r} 0 0 1 ${x + r} ${y} Z`;
}

/** The rig layer a part moves with (Avatar's transforms: the body leans, the head tilts, arms swing…). */
export type PartGroup = "body" | "tail" | "head" | "ears" | "face" | "armL" | "armR";

export type PlushPart = {
  /** The form's cache key (geometry only: two species with the same outline share one form). */
  key: string;
  group: PartGroup;
  /** Path data, joined into one outline. */
  paths: string[];
  color: string;
  /** The fringe's length (units; 0 a clean felt edge). */
  fur: number;
  /** How much the fibres show on its face (0–1). */
  pile?: number;
  /** Texels across its baked form. */
  res: number;
  /** How round it is front to back (0.4 flat – 1 a dome). */
  depth?: number;
  /** A row of spines: combed straight out from `ring`'s centre, root colour to `tip` between its radii. */
  spines?: { tip: string; ring: [number, number, number, number] };
  /**
   * Where it sits on its volume (the body or the head, centred on x = 100): across (−left, +right) and
   * depth (+ toward you), units. Turned to the side, a part moves round with the body by these.
   */
  anchor: [number, number];
  /** How flat it is (0 a volume that stays round, 1 a patch on the surface that foreshortens as it turns). */
  patch?: number;
  /** Turned to the side, mirror it (the tail swings out behind). */
  flip?: boolean;
  /** A patch on the face: turned to the side it's clipped to the head (its far side curves out of view). */
  clip?: boolean;
};

/**
 * A row of spines over an ellipse, as one tufted outline: the ellipse's rim and the spines past it
 * (`tuftsOnly`: just the spines, a row that lies over something else, the brow over the face).
 */
function spineRow(
  key: string,
  group: PartGroup,
  art: SpeciesArt,
  args: Parameters<typeof spineField>,
  lift: number,
  res: number,
  depth: number,
  tuftsOnly = false,
): PlushPart {
  const [cx, cy, rx, ry, , , , len] = args;
  const root = art.spineRoot ?? shade(art.body, -0.3);
  return {
    key,
    group,
    paths: tuftsOnly ? [spineField(...args)] : [ellipse(cx, cy, rx - 3, ry - 3), spineField(...args)],
    color: shade(art.spineMid ?? art.body, lift),
    fur: 1.6,
    pile: 1,
    res,
    depth: 0.5,
    spines: { tip: shade(art.spineTip ?? shade(root, 0.4), lift * 0.5), ring: [cx, cy, Math.min(rx, ry) * 0.92, Math.max(rx, ry) + len * 1.05] },
    // the spines lie on the back: turned to the side they swing round behind (tufts over the brow sit on the face)
    anchor: [0, depth],
    patch: tuftsOnly ? 0.8 : 0,
    clip: tuftsOnly,
  };
}

/** Every plush part of a species, back to front. */
export function partsFor(art: SpeciesArt): PlushPart[] {
  const parts: PlushPart[] = [];
  const longEars = art.ears === "long";
  const foot = art.foot ?? art.paw;
  const sleeve = art.sleeve ?? art.paw;

  // ── the body's layer
  if (art.tail) {
    parts.push({
      key: "tail",
      group: "tail",
      paths: ["M124 170 C150 172 170 154 170 128 C170 108 156 96 146 100 C154 112 156 128 148 142 C142 152 132 158 120 160 Z"],
      color: art.body,
      fur: 3.6,
      res: 64,
      anchor: [45, -25],
      patch: 0.4,
      flip: true,
    });
    parts.push({
      key: "tail-tip",
      group: "tail",
      paths: ["M146 100 C156 96 170 108 170 124 C164 120 156 116 150 112 C148 108 147 104 146 100 Z"],
      color: art.light,
      fur: 3,
      res: 40,
      anchor: [45, -24],
      patch: 0.4,
      flip: true,
    });
  }
  if (art.spines) {
    parts.push({
      key: "coat",
      group: "body",
      paths: [ellipse(100, 124, 52, 55)],
      color: shade(art.spineRoot ?? art.body, -0.15),
      fur: 0,
      pile: 0.6,
      res: 64,
      depth: 0.5,
      anchor: [0, -16],
    });
    parts.push(spineRow("coat-1", "body", art, [100, 126, 56, 62, 126, 414, 32, 14, 6.6, 7, 1], -0.14, 112, -14));
    parts.push(spineRow("coat-2", "body", art, [100, 126, 49, 55, 130, 410, 30, 13, 6.8, 6, 2], 0, 104, -10));
    parts.push(spineRow("coat-3", "body", art, [100, 126, 42, 48, 134, 406, 27, 12, 7, 6, 8], 0.08, 96, -6));
  }
  parts.push({ key: "body", group: "body", paths: [ellipse(100, 146, 44, 39)], color: art.body, fur: art.spines ? 1.6 : 4, res: 96, anchor: [0, 0] });
  parts.push({
    key: art.mask ? "belly-wide" : "belly",
    group: "body",
    paths: [ellipse(100, 152, art.mask ? 33 : 28, art.mask ? 31 : 26)],
    color: art.light,
    fur: 2.4,
    pile: 0.45,
    res: 72,
    depth: 0.5,
    anchor: [0, 32],
    patch: 1,
  });
  parts.push({
    key: "foot-l",
    group: "body",
    paths: [ellipse(74, 180, 16.5, 12.5, -18, [74, 181])],
    color: foot,
    fur: art.beak ? 0 : 2,
    res: 48,
    depth: 0.55,
    anchor: [-26, 36],
    patch: 0.35,
  });
  parts.push({
    key: "foot-r",
    group: "body",
    paths: [ellipse(126, 180, 16.5, 12.5, 18, [126, 181])],
    color: foot,
    fur: art.beak ? 0 : 2,
    res: 48,
    depth: 0.55,
    anchor: [26, 36],
    patch: 0.35,
  });

  // ── the head's layer (ears behind it on their own layer)
  switch (art.ears) {
    case "round":
      parts.push({ key: "ear-round-l", group: "ears", paths: [ellipse(64, 52, 15, 15)], color: art.body, fur: 2.6, res: 48, anchor: [-36, 0], patch: 0.6 });
      parts.push({ key: "ear-round-r", group: "ears", paths: [ellipse(136, 52, 15, 15)], color: art.body, fur: 2.6, res: 48, anchor: [36, 0], patch: 0.6 });
      parts.push({
        key: "ear-round-in-l",
        group: "ears",
        paths: [ellipse(65, 53, 8, 8)],
        color: art.innerEar,
        fur: 1.2,
        pile: 0.6,
        res: 32,
        depth: 0.4,
        anchor: [-35, 1],
        patch: 0.6,
      });
      parts.push({
        key: "ear-round-in-r",
        group: "ears",
        paths: [ellipse(135, 53, 8, 8)],
        color: art.innerEar,
        fur: 1.2,
        pile: 0.6,
        res: 32,
        depth: 0.4,
        anchor: [35, 1],
        patch: 0.6,
      });
      break;
    case "pointed":
      parts.push({
        key: "ear-point-l",
        group: "ears",
        paths: ["M56 70 Q58 36 70 22 Q84 38 92 56 Z"],
        color: art.body,
        fur: 2.2,
        res: 56,
        anchor: [-26, 0],
        patch: 0.6,
      });
      parts.push({
        key: "ear-point-r",
        group: "ears",
        paths: ["M144 70 Q142 36 130 22 Q116 38 108 56 Z"],
        color: art.body,
        fur: 2.2,
        res: 56,
        anchor: [26, 0],
        patch: 0.6,
      });
      parts.push({
        key: "ear-point-in-l",
        group: "ears",
        paths: ["M64 60 Q66 40 71 32 Q79 42 84 54 Z"],
        color: art.light,
        fur: 2.4,
        pile: 0.8,
        res: 40,
        depth: 0.35,
        anchor: [-25, 1],
        patch: 0.6,
      });
      parts.push({
        key: "ear-point-in-r",
        group: "ears",
        paths: ["M136 60 Q134 40 129 32 Q121 42 116 54 Z"],
        color: art.light,
        fur: 2.4,
        pile: 0.8,
        res: 40,
        depth: 0.35,
        anchor: [25, 1],
        patch: 0.6,
      });
      break;
    case "long": {
      const fall = 10 + (art.earFall ?? 0);
      parts.push({
        key: `ear-long-l-${fall}`,
        group: "ears",
        paths: [ellipse(82, 30, 12.5, 31, -fall, [82, 58])],
        color: art.body,
        fur: 2.6,
        res: 64,
        anchor: [-18, 0],
        patch: 0.5,
      });
      parts.push({
        key: `ear-long-r-${fall}`,
        group: "ears",
        paths: [ellipse(118, 30, 12.5, 31, fall, [118, 58])],
        color: art.body,
        fur: 2.6,
        res: 64,
        anchor: [18, 0],
        patch: 0.5,
      });
      parts.push({
        key: `ear-long-in-l-${fall}`,
        group: "ears",
        paths: [ellipse(82, 33, 6.5, 23, -fall, [82, 58])],
        color: art.innerEar,
        fur: 1.2,
        pile: 0.6,
        res: 48,
        depth: 0.35,
        anchor: [-17, 1],
        patch: 0.5,
      });
      parts.push({
        key: `ear-long-in-r-${fall}`,
        group: "ears",
        paths: [ellipse(118, 33, 6.5, 23, fall, [118, 58])],
        color: art.innerEar,
        fur: 1.2,
        pile: 0.6,
        res: 48,
        depth: 0.35,
        anchor: [17, 1],
        patch: 0.5,
      });
      break;
    }
    case "tufts":
      parts.push({
        key: "ear-tuft-l",
        group: "ears",
        paths: ["M58 64 Q52 44 64 36 Q76 34 82 50 Z"],
        color: art.body,
        fur: 2.6,
        res: 40,
        anchor: [-34, 0],
        patch: 0.5,
      });
      parts.push({
        key: "ear-tuft-r",
        group: "ears",
        paths: ["M142 64 Q148 44 136 36 Q124 34 118 50 Z"],
        color: art.body,
        fur: 2.6,
        res: 40,
        anchor: [34, 0],
        patch: 0.5,
      });
      break;
    default:
      break;
  }
  if (art.spines) {
    parts.push(spineRow("crown-1", "head", art, [100, 88, 48, 42, 150, 390, 26, 14, 7, 6, 3], -0.1, 104, -14));
    parts.push(spineRow("crown-2", "head", art, [100, 88, 46, 40, 158, 382, 24, 13, 7, 5, 4], 0.04, 96, -12));
  }
  parts.push({
    key: longEars ? "head-narrow" : "head",
    group: "head",
    paths: [ellipse(100, 87, longEars ? 46 : 48, 42)],
    color: art.spines ? shade(art.spineRoot ?? art.body, 0.18) : art.body,
    fur: art.spines ? 1.6 : 4,
    res: 96,
    anchor: [0, 0],
  });
  if (art.spines) parts.push(spineRow("crown-3", "head", art, [100, 91, 44, 38, 164, 376, 22, 12, 7, 4, 5], 0.04, 96, -9));
  if (art.mask) {
    if (art.id === "penguin") {
      parts.push({
        key: "mask-penguin",
        group: "head",
        paths: [ellipse(86, 96, 22, 26), ellipse(114, 96, 22, 26), ellipse(100, 108, 26, 16)],
        color: art.light,
        fur: 1.8,
        pile: 0.45,
        res: 80,
        depth: 0.45,
        anchor: [0, 30],
        patch: 1,
        clip: true,
      });
    } else if (art.id === "owl") {
      parts.push({
        key: "mask-owl",
        group: "head",
        paths: ["M100 74 C92 62 62 62 60 86 C58 104 76 116 100 120 C124 116 142 104 140 86 C138 62 108 62 100 74 Z"],
        color: art.light,
        fur: 2,
        pile: 0.45,
        res: 80,
        depth: 0.45,
        anchor: [0, 30],
        patch: 1,
        clip: true,
      });
    } else {
      // the hedgehog's face: wide, full-cheeked, a little square (the plush's)
      parts.push({
        key: "mask-face",
        group: "head",
        paths: ["M56 96 C56 68 76 58 100 58 C124 58 144 68 144 96 C144 120 126 133 100 133 C74 133 56 120 56 96 Z"],
        color: art.light,
        fur: 2.2,
        pile: 0.4,
        res: 88,
        depth: 0.55,
        anchor: [0, 30],
        patch: 1,
        clip: true,
      });
    }
  }
  if (art.spines) parts.push(spineRow("brow-tufts", "head", art, [100, 94, 43, 37, 188, 352, 15, 12, 6.4, 3, 6], 0.1, 88, 31, true));
  if (art.ears === "small") {
    parts.push({
      key: "ear-small-l",
      group: "head",
      paths: [ellipse(68, 67, 11, 10.2, -20)],
      color: art.light,
      fur: 2,
      res: 40,
      anchor: [-32, 10],
      patch: 0.6,
    });
    parts.push({ key: "ear-small-r", group: "head", paths: [ellipse(132, 67, 11, 10.2, 20)], color: art.light, fur: 2, res: 40, anchor: [32, 10], patch: 0.6 });
    parts.push({
      key: "ear-small-in-l",
      group: "head",
      paths: [ellipse(68.5, 67.6, 8.2, 7.5, -20)],
      color: art.innerEar,
      fur: 1,
      pile: 0.5,
      res: 32,
      depth: 0.35,
      anchor: [-31, 11],
      patch: 0.6,
    });
    parts.push({
      key: "ear-small-in-r",
      group: "head",
      paths: [ellipse(131.5, 67.6, 8.2, 7.5, 20)],
      color: art.innerEar,
      fur: 1,
      pile: 0.5,
      res: 32,
      depth: 0.35,
      anchor: [31, 11],
      patch: 0.6,
    });
  }

  // ── the face's layer (it shifts as the head turns)
  if (art.cheeks) {
    parts.push({
      key: "cheeks",
      group: "face",
      paths: ["M50 97 C42 112 62 131 100 131 C138 131 158 112 150 97 C140 104 125 103 116 96 C110 92 106 93 100 93 C94 93 90 92 84 96 C75 103 60 104 50 97 Z"],
      color: art.light,
      fur: 2.6,
      pile: 0.5,
      res: 80,
      depth: 0.5,
      anchor: [0, 34],
      patch: 1,
      clip: true,
    });
  } else if (!art.mask) {
    parts.push({
      key: "snout",
      group: "face",
      paths: [ellipse(100, 102, 20, 14)],
      color: art.light,
      fur: 1.8,
      pile: 0.5,
      res: 56,
      depth: 0.7,
      anchor: [0, 40],
      patch: 0.9,
      clip: true,
    });
  }
  if (art.eyePatch) {
    parts.push({
      key: "eye-patch",
      group: "face",
      paths: ["M100 80 C93 70 73 70 70 86 C68 98 74 104 82 106 L118 106 C126 104 132 98 130 86 C127 70 107 70 100 80 Z"],
      color: art.light,
      fur: 1.6,
      pile: 0.45,
      res: 64,
      depth: 0.4,
      anchor: [0, 37],
      patch: 1,
      clip: true,
    });
  }
  if (!art.beak)
    parts.push({
      key: "muzzle",
      group: "face",
      paths: [ellipse(100, 100, 12, 8.6)],
      color: art.light,
      fur: 1.2,
      pile: 0.7,
      res: 40,
      depth: 0.8,
      anchor: [0, 44],
      patch: 0.8,
      clip: true,
    });

  // ── the arms (each on its own layer)
  for (const [group, x] of [
    ["armL", 67],
    ["armR", 133],
  ] as const) {
    const y = 126;
    if (art.flippers) {
      parts.push({
        key: `flipper-${group}`,
        group,
        paths: [ellipse(x, y + 20, 8, 23)],
        color: art.paw,
        fur: 2,
        res: 48,
        anchor: [group === "armL" ? -33 : 33, 10],
      });
    } else {
      parts.push({
        key: `sleeve-${group}`,
        group,
        paths: [roundRect(x - 9.5, y - 5, 19, 34, 9.5)],
        color: sleeve,
        fur: 2.6,
        res: 48,
        anchor: [group === "armL" ? -33 : 33, 10],
      });
      parts.push({
        key: `paw-${group}`,
        group,
        paths: [ellipse(x, y + 31, 10.8, 9.4)],
        color: art.paw,
        fur: 1.4,
        pile: 0.7,
        res: 40,
        depth: 0.7,
        anchor: [group === "armL" ? -33 : 33, 11],
      });
    }
  }
  return parts;
}
