/**
 * The avatar (web): the filmed creature (presence/media) when the switch says filmed and the set has this species in this state; otherwise
 * the drawn rig, AvatarSvg.tsx. iOS and Android draw the plush one (Avatar.native.tsx).
 */
import { useCreatureArt } from "../media/art";
import { FilmedCreature } from "../media/FilmedCreature";
import { hasFilmed } from "../media/media";
import { type AvatarProps, AvatarSvg } from "./AvatarSvg";

export type { AvatarProps } from "./AvatarSvg";
/** The drawn rig alone, whatever the switch says (the lab's side-by-side). */
export { AvatarSvg as DrawnAvatar } from "./AvatarSvg";

export function Avatar(props: AvatarProps) {
  const art = useCreatureArt();
  if (art === "filmed" && hasFilmed(props.species, props.state)) return <FilmedCreature {...props} />;
  return <AvatarSvg {...props} />;
}
