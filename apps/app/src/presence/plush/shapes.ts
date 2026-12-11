/**
 * The plush bots' bodies: what each shape is called, its colour and where its face sits. The outlines
 * themselves are geometry (outlines.native.ts, Skia), drawn in a 100 × 100 box with room round it.
 *
 *   SHAPES.star.face          // { x, y, scale }: the eyes' centre and size on the body
 */
import { t } from "@lingui/core/macro";

export type ShapeId =
  | "circle"
  | "square"
  | "hexagon"
  | "triangle"
  | "shield"
  | "star"
  | "flower"
  | "clover"
  | "ghost"
  | "cloud"
  | "pill"
  | "drop"
  | "blob"
  | "heart";

export type ShapeSpec = {
  id: ShapeId;
  label: string;
  /** The body's colour (sRGB hex). */
  color: string;
  /** Where the eyes sit (design units) and how big they are (1: the default pair). */
  face: { x: number; y: number; scale: number };
};

export const SHAPES: Record<ShapeId, ShapeSpec> = {
  circle: {
    id: "circle",
    get label() {
      return t`Circle`;
    },
    color: "#8C6BF2",
    face: { x: 50, y: 50, scale: 1 },
  },
  square: {
    id: "square",
    get label() {
      return t`Square`;
    },
    color: "#3DAEF2",
    face: { x: 50, y: 50, scale: 1 },
  },
  hexagon: {
    id: "hexagon",
    get label() {
      return t`Hexagon`;
    },
    color: "#EF7868",
    face: { x: 50, y: 51, scale: 0.95 },
  },
  triangle: {
    id: "triangle",
    get label() {
      return t`Triangle`;
    },
    color: "#D25AEA",
    face: { x: 50, y: 62, scale: 0.88 },
  },
  shield: {
    id: "shield",
    get label() {
      return t`Shield`;
    },
    color: "#4C86EC",
    face: { x: 50, y: 47, scale: 0.95 },
    // a crest: a flat top with soft shoulders, straight sides, then a long curve to a rounded point
  },
  star: {
    id: "star",
    get label() {
      return t`Star`;
    },
    color: "#F3C845",
    face: { x: 50, y: 53, scale: 0.8 },
  },
  flower: {
    id: "flower",
    get label() {
      return t`Flower`;
    },
    color: "#3DC47B",
    face: { x: 50, y: 50, scale: 0.92 },
  },
  clover: {
    id: "clover",
    get label() {
      return t`Clover`;
    },
    color: "#45BCEB",
    face: { x: 50, y: 50, scale: 1 },
  },
  ghost: {
    id: "ghost",
    get label() {
      return t`Ghost`;
    },
    color: "#F1EFF6",
    face: { x: 50, y: 45, scale: 0.95 },
    // a dome, straight sides, and a hem of three soft scallops
  },
  cloud: {
    id: "cloud",
    get label() {
      return t`Cloud`;
    },
    color: "#D3DBEA",
    face: { x: 50, y: 57, scale: 0.92 },
  },
  pill: {
    id: "pill",
    get label() {
      return t`Pill`;
    },
    color: "#A3A2F2",
    face: { x: 50, y: 51, scale: 0.9 },
  },
  drop: {
    id: "drop",
    get label() {
      return t`Drop`;
    },
    color: "#22C4B6",
    face: { x: 50, y: 62, scale: 0.9 },
    // a round bottom pulled up into a soft tip
  },
  blob: {
    id: "blob",
    get label() {
      return t`Blob`;
    },
    color: "#8ED25E",
    face: { x: 49, y: 50, scale: 1 },
  },
  heart: {
    id: "heart",
    get label() {
      return t`Heart`;
    },
    color: "#F0789F",
    face: { x: 50, y: 46, scale: 0.92 },
  },
};

export const SHAPE_IDS = Object.keys(SHAPES) as ShapeId[];
