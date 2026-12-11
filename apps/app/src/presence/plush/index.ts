/**
 * The shape bots (V2 avatars): plush shapes with a living face, the second set of looks beside the creatures (presence/looks.ts):
 * chosen in Make it yours or Settings → Appearance, then drawn wherever your Sylo appears. Creatures (presence/rig) are the default;
 * every bot is in the lab (/lab?section=bots). Their renderer (field.native.ts, shader.native.ts) is shared with the creatures,
 * so keep it working for both; the web draws them flat from the same outlines (geometry.ts).
 */
export { PlushBot } from "./PlushBot";
export type { PlushBotProps } from "./PlushBot.types";
export { SHAPE_IDS, SHAPES, type ShapeId } from "./shapes";
export type { PlushState } from "./sim";
