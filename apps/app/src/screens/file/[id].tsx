/**
 * A file of your Drive, full screen over the shell (no tab bar): src/features/library/ItemScreen.tsx. /file/<id> redirects here.
 *
 * Dev (headless): /file/letter-faucet · /file/montreal-receipts · /file/email-priya ·
 * /file/hydro-september · /file/porter-k7q2 · /file/photo-pepper · /file/link-casalume ·
 * /file/script-receipts … · ?autoplay=delete · ?zoom=2 · ?y=<offset>|end · ?rm=1.
 */
import { ItemScreen } from "@/features/library/ItemScreen";
import { WindowTop } from "@/nav/WindowTop";

export default function LibraryItem() {
  return (
    <WindowTop>
      <ItemScreen />
    </WindowTop>
  );
}
