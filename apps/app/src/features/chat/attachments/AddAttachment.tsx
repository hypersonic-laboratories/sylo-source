/**
 * The composer's leading "+" and everything behind it: the sheet "Add to this message" (the newest photos, Camera, Photos and Files), what the
 * person picks, and what is said when not all of it fits. Where attachments can't be added (no connection, or a Sylo that takes none) the button is plainly off.
 *
 *   <AddAttachment frame={capsuleRef} />      at the start of the composer's row; `frame` is the composer, whose width the panel follows
 *   <AddAttachment frame={capsuleRef} off={why} />      a thread that takes none now: the "+" stays, dimmed, and a press on it says `why` over the composer
 *   <AddAttachment frame={capsuleRef} own={route} />   a composer with a port: the port says whether it takes them and where a chip goes up
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, type RefObject, useEffect, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { reportError } from "@/core/errors/reporting";
import { haptic, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale } from "@/ui";
import { DISC, DISC_INSET, PRESS_BOX } from "../composer-targets";
import { type Anchor, AttachSheet, type Choice } from "./AttachSheet";
import { say } from "./notes";
import { canCamera, fromRoll, pickFiles, pickPhotos, takePhoto } from "./pick";
import type { PickResult, RecentPhoto } from "./pick-types";
import { settle } from "./settle";
import { type AttachRoute, useCanAttach, useStaged } from "./state";
import { disabledWords, take } from "./take";

const SLOT = DISC;

export function AddAttachment({ frame, own, off }: { frame?: RefObject<ComponentRef<typeof View> | null>; own?: AttachRoute; off?: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const linked = useCanAttach(own);
  const { room, max } = useStaged();
  const can = off === undefined && linked;
  const why = can ? undefined : (off ?? disabledWords());
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);
  const box = useRef<ComponentRef<typeof View>>(null);

  // the "+" and the composer around it, read where they are now (the window moves them when it is resized, folded or turned). The sheet opens over the drawn
  // disc, not the press box around it, so the box's inset is taken back
  const measure = (then?: () => void) => {
    const at = box.current;
    // a window that can't measure still opens it
    if (at === null) return then?.();
    at.measureInWindow((x, y, width, height) => {
      const put = (column?: { x: number; width: number }) => {
        setAnchor({ x: x + DISC_INSET, y: y + DISC_INSET, width: width - 2 * DISC_INSET, height: height - 2 * DISC_INSET, column });
        then?.();
      };
      const around = frame?.current;
      if (around) around.measureInWindow((cx, _cy, cw) => put({ x: cx, width: cw }));
      else put();
    });
  };

  const show = () => measure(() => setOpen(true));

  // open, the window changed size: the page re-lays out a frame or two later, so read again once it has, and once it has settled
  const { width: windowW, height: windowH } = useWindowDimensions();
  useEffect(() => {
    if (!open) return;
    const early = setTimeout(() => measure(), 60);
    const late = setTimeout(() => measure(), 350);
    return () => {
      clearTimeout(early);
      clearTimeout(late);
    };
  }, [open, windowW, windowH]);

  const choose = (choice: Choice) => {
    setOpen(false);
    const picking: Promise<PickResult> = choice === "camera" ? takePhoto() : choice === "photos" ? pickPhotos(room) : pickFiles(room);
    void settle(picking, choice, { take, say, report: (error) => reportError(error, "attach.pick") });
  };

  // the roll's photos are staged at once, as they are; the chip shows the original and shrinking waits for its upload
  const chooseFromRoll = (photos: RecentPhoto[]) => {
    setOpen(false);
    take({ picked: fromRoll(photos) });
  };

  return (
    <>
      <View ref={box} collapsable={false}>
        <PressableScale
          // a dimmed "+" still takes the press, to say why it is off in the line over the composer: its reason was only a screen reader's hint, never seen
          onPress={() => {
            if (why !== undefined) return say(why);
            haptic("select");
            show();
          }}
          accessibilityState={{ disabled: !can }}
          pressScale="pressSmall"
          accessibilityLabel={t`Add to this message`}
          accessibilityHint={why}
          // the press box is the target: a slop past it would reach the field and the mic
          hitSlop={0}
          containerStyle={PRESS_BOX}
          style={[styles.slot, { backgroundColor: colors.bg.muted, opacity: can ? 1 : 0.45 }]}
        >
          <SymbolView name={{ ios: "plus", android: "add", web: "add" }} size={18} weight="semibold" tintColor={colors.text.secondary} />
        </PressableScale>
      </View>
      <AttachSheet
        open={open}
        room={room}
        max={max}
        camera={canCamera()}
        anchor={anchor}
        onClose={() => setOpen(false)}
        onChoose={choose}
        onRoll={chooseFromRoll}
      />
    </>
  );
}

const styles = StyleSheet.create({
  // the 34 pt disc is drawn in the middle of a 44 pt press box (../composer-targets.ts), as the send circle at the other end
  slot: { width: SLOT, height: SLOT, borderRadius: SLOT / 2, alignItems: "center", justifyContent: "center" },
});
