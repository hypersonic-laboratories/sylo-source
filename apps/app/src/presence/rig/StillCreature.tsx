/**
 * StillCreature: a creature held in a state's still pose, for many at once (a sticker book). iOS and Android draw the still SVG itself
 * (AvatarSvg.tsx StillAvatarSvg: one picture, no Reanimated); the web draws each pose once as an image and reuses it
 * (StillCreature.web.tsx). Same props as StillAvatarSvg.
 *
 *   <StillCreature species="fox" state="wave" size={72} shadow={false} />
 */
export { type StillAvatarProps as StillCreatureProps, StillAvatarSvg as StillCreature } from "./AvatarSvg";
