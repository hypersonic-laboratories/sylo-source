/**
 * How big the tab's face is, as arithmetic (pure, so it is tested as it is; TabAvatar.tsx draws it). The slot the face sits in is always `TAB_AVATAR`; the
 * face is the Appearance size, no larger than its `cap`.
 */
import { type AvatarSize, avatarSize } from "@/features/chat/avatar-size";

/** The face's diameter, ring included, and its hit: 56, on every platform. */
export const TAB_AVATAR = 56;

/**
 * The face's diameter by Settings → Appearance → Avatar size: Small 36, Medium 44, Large 52, Extra large 56 (the default, so a phone that never
 * chose shows 56). The slot it sits in stays TAB_AVATAR, so a size change never moves the title beside it.
 */
const TAB_FACE: Record<Exclude<AvatarSize, "hidden">, number> = { small: 36, medium: 44, large: 52, xlarge: 56 };

/** The face's diameter in points: 0 where the person hid it; else their size, at most `cap` (the rail's slot is narrower than a title row's, so it passes `desk.face`). */
export function tabAvatarPt(size: string | null | undefined, cap: number = TAB_AVATAR): number {
  const id = avatarSize(size);
  return id === "hidden" ? 0 : Math.min(TAB_FACE[id], cap);
}
