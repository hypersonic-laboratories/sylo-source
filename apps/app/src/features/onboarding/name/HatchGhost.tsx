/**
 * The hatchling as the egg drew it, for a page that opens on it (NameStage's Arrival): on a dark scene, or a drawn rig, the pod's window is
 * the light plate, so the pod fades in while this one, the creature exactly as the egg scene had it, fades out over the same few frames.
 * `round`: a filmed creature, which the egg drew in a round window of its own (zoomed like the pod's), so the ghost is that window at the
 * pod window's size; a drawn rig or bot is drawn bare, at the size the pod draws its creature.
 */
import { PlushBot } from "@/presence/plush/PlushBot";
import { Avatar } from "@/presence/rig/Avatar";
import { useOnboarding } from "@/state/onboarding";

export function HatchGhost({ size, round = false }: { size: number; round?: boolean }) {
  const species = useOnboarding((s) => s.species);
  const bot = useOnboarding((s) => s.bot);
  return bot ? (
    <PlushBot shape={bot} state="idle" size={size} paused pokeable={false} shadow={false} />
  ) : (
    <Avatar species={species} state="idle" size={size} live={false} shadow={false} framing={round ? "round" : undefined} />
  );
}
