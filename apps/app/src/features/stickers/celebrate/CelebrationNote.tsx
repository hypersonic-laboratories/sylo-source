/**
 * A sticker moment as a note (./moment): the app's own Banner, dropped from the top under the status bar, with the sticker's art as its mark,
 * a small word over it ("Your first sticker!", "New sticker", with how many more) and the sticker's line. It is not a dialog: nothing under
 * it is dimmed, blurred, hidden or locked, and it sits at the top, clear of the reply the person waited for (at the bottom of the chat) and
 * of the composer, so the chat stays readable, scrolls and takes a message while it shows. A tap, a swipe up or letting go (4 s, 8 s under a
 * screen reader) all keep the sticker, since it was seen; a tap also opens the book it went into (Your Sylo's Achievements), as the card's See all does.
 * The host (./CelebrationHost) mounts it.
 */
import { openYourSylo } from "@/features/sylo/open";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Banner } from "@/ui/Banner";

import { useStickerLook } from "../art/use-sticker-look";
import { CelebrationSticker } from "./CelebrationSticker";
import { noteWords } from "./moment";
import { keepShowing, type ShowingCard } from "./store";

/** The mark's size: the Banner's mark box (pt). */
const MARK = 24;

export function CelebrationNote({ card, onDone }: { card: ShowingCard; onDone: () => void }) {
  useLanguageUpdates();
  const species = useStickerLook();
  const { show } = card;
  const { label, title } = noteWords(show);
  return (
    <Banner
      label={label}
      title={title}
      mark={show.kind === "summary" ? undefined : <CelebrationSticker id={show.sticker.id} size={MARK} species={species} />}
      onPress={() => {
        keepShowing();
        openYourSylo({ section: "achievements" });
      }}
      onDone={() => {
        keepShowing();
        onDone();
      }}
    />
  );
}
