/**
 * The takeover: a real browser task, full screen, for the person to take control of.
 *
 *   ┌──────────────────────────────────────┐
 *   │ (×)     You have control [Hand back] │   X closes (handing back if you drive); Hand back stays here
 *   │         example.com                  │   watching: the task's title, then "example.com · Working"
 *   │ ╭──────────────────────────────────╮ │
 *   │ │ the box's whole Chrome window,   │ │   edge to edge; the window is the viewer's shape, so it is never letterboxed
 *   │ │ pinch to zoom, drag to pan       │ │
 *   │ ╰──────────────────────────────────╯ │
 *   │ [ Stop task ] [ ⌨  ✋  ⧉  📋        ] │   watching: [ Stop task ] [ Take control ]
 *   └──────────────────────────────────────┘
 *
 * The device's keyboard opens by itself when the page focuses a field (the box says so) and types straight into it; Keyboard raises it by
 * hand. Copy and Paste move text between the page and the device's clipboard. Stop asks first; handing back asks nothing.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import * as Clipboard from "expo-clipboard";
import { StatusBar } from "expo-status-bar";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Dimensions, Modal, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { browserName } from "@/core/browser/names";
import { useLandscapeAllowed } from "@/core/platform/orientation";
import { isLargeScreen, usesRail } from "@/core/platform/screen-size";
import { useLanguageUpdates } from "@/i18n/Provider";
import { typed } from "../../../../core/browser/input";
import type { KeptFrame } from "../../../../core/browser/last-frames";
import type { ViewHandle, ViewState } from "../../../../core/browser/views";
import { haptic, layout, radius } from "../../../../design";
import { ModalBackdrop, PressableScale, Text } from "../../../../ui";
import { SidePanel } from "../../../../ui/side-panel/SidePanel";
import { useSidePanel } from "../../../../ui/side-panel/use-side-panel";
import { LiveMark } from "../live/LiveMark";
import { HANDS_TAKE_LABEL, holdShown, holdTitle, holdWithoutView, noViewToTake, takeoverNote } from "../live/waiting";
import { CopiedNote } from "./CopiedNote";
import { clipboardAfterPaste, mayProbeClipboard } from "./clipboard";
import { clearCopyNote } from "./copied";
import { setTakeoverDock } from "./dock";
import { HeaderSub } from "./HeaderSub";
import { HoldNote } from "./HoldNote";
import { headerParts, headerSub } from "./header";
import { chord } from "./keyboard";
import { KEYBOARD_EVENTS } from "./keyboard-events";
import { Pill } from "./Pill";
import { ProxyKeyboard } from "./ProxyKeyboard";
import { chromeFolds, useStageGeometry } from "./stage-geometry";
import { TabStrip } from "./TabStrip";
import { PANEL, TakeoverPanel, usePanelPalette } from "./TakeoverPanel";
import { TakeoverStage } from "./TakeoverStage";
import { showsTabs } from "./tabs";
import { useTakeover } from "./use-takeover";
import { pictureSize } from "./viewport";

const COLUMN = 720;
/** The width of the landscape column of buttons beside the page. */
const RAIL = 152;
/** The least room the landscape column keeps from the screen's top and bottom edges, which a system bar may take more of (the insets). */
const RAIL_EDGE = 16;
const MARGIN = 16;
/** The picture's side margin: 12 dp in from the screen's edge, where the header and footer sit 16 dp in. */
const PICTURE_MARGIN = 12;
/** Between the header and the picture, and the picture and the footer: 18 dp and 16 dp. */
const PICTURE_GAP = 18;
const PICTURE_BOTTOM = 16;
const CLOSE: SymbolViewProps["name"] = { ios: "xmark", android: "close", web: "close" };
const KEYBOARD: SymbolViewProps["name"] = { ios: "keyboard", android: "keyboard", web: "keyboard" };
const PAN: SymbolViewProps["name"] = { ios: "hand.point.up.left.fill", android: "pan_tool_alt", web: "pan_tool_alt" };
const COPY: SymbolViewProps["name"] = { ios: "square.on.square", android: "filter_none", web: "filter_none" };
const PASTE: SymbolViewProps["name"] = { ios: "doc.on.clipboard", android: "content_paste", web: "content_paste" };

export function TakeoverScreen({
  state,
  handle,
  title,
  status,
  queued,
  needsYou,
  needsWhat,
  noBrowser = false,
  vaultOnPhone = false,
  vaultLine,
  domain,
  driving,
  held = false,
  elsewhere = false,
  otherTitle,
  notice,
  stoppable,
  sylo,
  chrome,
  unnamed,
  still,
  kept,
  onStage,
  onWatch,
  onSwitch,
  onTake,
  onHandBack,
  onClose,
  onGiveWay,
  onStop,
}: {
  state: ViewState;
  handle: ViewHandle | undefined;
  /** Told once, as soon as the stage has a size: the view is asked for with that shape, so its first picture is laid out for it. */
  onStage?: (size: { readonly width: number; readonly height: number }) => void;
  /** The task's own title: what the header says while watching. */
  title: string;
  /** Where the open task stands ("Working", "Waiting for you"), before the domain; an ended task has no live view. */
  status: string;
  /** The task waits for a browser (it has none yet): its stage says so; left out, its status says. */
  queued?: boolean;
  /** The task waits on the person (a question, an approval), not on a browser: its stage says this ("{name} needs you") instead of connecting. */
  needsYou?: string | undefined;
  /** What the task needs of the person, in a sentence ("united.com needs you to sign in."), under that line. */
  needsWhat?: string | undefined;
  /**
   * The task waits for a browser exactly (`waitingForBrowser`, core/browser/tasks.ts): it has none to take over, so Take control is not offered. Not
   * `queued`, which also reads a question or an approval asked of the person: that task has its browser, and the person can take it.
   */
  noBrowser?: boolean;
  /** The task waits on a request only a full device's Vault answers, and this is a browser's web login with no key (rule 915): it watches, and Take control is not offered. */
  vaultOnPhone?: boolean;
  /** What the header says of that step (cards/browser/vault-step.ts): "Signing in with your saved login" while a device answers it by itself, else the device he is using. */
  vaultLine?: string | undefined;
  domain: string;
  driving: boolean;
  /** Your Sylo says the person holds the task's browser, though this view does not drive it (it was left without handing back): Take control picks it up again. */
  held?: boolean;
  /** Another of the person's screens holds the task (not this view, and not a hold nobody drives): the screen says so, and Take control moves the hold here. */
  elsewhere?: boolean;
  /** The title of the task in the person's hands on this screen that this one waits behind (`state.blockedRun`), for the words of that wait. */
  otherTitle?: string | undefined;
  /** One line of news under the header: what a take-over that never gave the browser says. */
  notice?: string | undefined;
  /** Whether Stop is offered (the task is still going). */
  stoppable: boolean;
  /** What the person calls their Sylo. */
  sylo: string;
  /**
   * The person's own Chrome the task runs in, named as the other screens name it ("Chrome on Mac", "Your Chrome"), from the hosts and this device's grant
   * (`placeNamed`); left out for the cloud's browser. It names the header before any sealed stream has started, and when none will.
   */
  chrome?: string | undefined;
  /** What a browser whose place is not known is called ("The browser"), so the screen never names Sylo's own browser for it (rule 766); left out for a known place. */
  unnamed?: string | undefined;
  /** The task's latest still of its page: shown under the connecting words until the first frame plays, so the picture area opens on the page. */
  still?: string | undefined;
  /** The phone's own last frame of the task's stream, for a view that was live and is reconnecting (the stage's rule, live/waiting.ts). Required: the view's hook gives it (`useLiveView`). */
  kept: KeptFrame | undefined;
  /** Asks for the view again (the stage's Watch again); left out, the view handle's own. */
  onWatch?: (() => void) | undefined;
  /** Hands back the task in the person's hands on this screen and plays this one, taking it too when `take`: the way out of a wait behind it (`state.blockedBy`). */
  onSwitch?: ((take: boolean) => void) | undefined;
  onTake(): void;
  onHandBack(): void;
  onClose(): void;
  /** Leaves for Your Sylo's page, which opens on the panel's edge: closes without going back to the task's sheet it was opened from. */
  onGiveWay?(): void;
  onStop(): void;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  // (a phone or tablet app keeps the full screen: the panel is the web's and the desktop window's, the right side panel beside the chat)
  const { fits: wide, width: panelWidth } = useSidePanel();
  const palette = usePanelPalette();
  // the stage's wording: what the task waits for (a question asked of the person reads as waiting too)
  const waiting = queued ?? status === t`Waiting`;
  // a task still waiting for a browser has none to take over: its screen offers Stop alone until it has one
  // (nor one whose view cannot come: a browser's web login on a task in the person's own Chrome, or a phone with no biometric check)
  // (nor until a frame of the page is on screen: a press over a picture that has not come, a lost connection or no window takes control of nothing)
  const [framed, setFramed] = useState(false);
  // the run's hold, as this render shows it: not once the view says the hold ended (`tookBack`), so Hand back goes in the render that says Sylo has the browser again
  const heldNow = !!held && state.tookBack !== true;
  // The person's hands are full on this screen (another task of theirs is held here): one tap hands that one back and takes this one, and the words say so
  const switching = state.blockedBy === "hands" && onSwitch !== undefined && !noBrowser && !vaultOnPhone;
  const canTake = (!noBrowser && !vaultOnPhone && !noViewToTake(state) && !holdWithoutView(state, heldNow) && framed) || switching;
  const takeLabel = switching ? HANDS_TAKE_LABEL() : heldNow ? t`Take control again` : t`Take control`;
  const takePress = switching ? () => onSwitch?.(true) : onTake;
  const takeHint = switching
    ? otherTitle === undefined
      ? t`Hands the other task back to ${sylo}, then takes this task`
      : t`Hands “${otherTitle}” back to ${sylo}, then takes this task`
    : t`${sylo} waits while you use the page`;
  // (a narrow web window is a phone's shape with a mouse or a touch screen: it gets the phone's toolbar, the Keyboard button too)
  const narrow = Platform.OS === "web" && !wide;
  const [nudge, setNudge] = useState(0);
  const [keyboard, setKeyboard] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [device, setDevice] = useState<string | undefined>(mayProbeClipboard(Platform.OS) ? undefined : "text");
  // real video frames are on screen: the header says "Live", beside the picture and never over it
  const [live, setLive] = useState(false);

  // The device's keyboard going away puts the Keyboard button back to off (it may take itself away: its own hide key).
  useEffect(() => KEYBOARD_EVENTS.onHide(() => setKeyboard(false)), []);

  // The chat gives the panel its page: it shrinks to the left of it (the shell pads it by the panel's width).
  useEffect(() => {
    if (!wide) return;
    setTakeoverDock(panelWidth);
    return () => setTakeoverDock(0);
  }, [wide, panelWidth]);

  const send = (messages: readonly ArrayBuffer[]) => handle?.send(messages);
  const holds = state.holdsControl;
  // The tabs of the window the person's own Chrome shows: the cloud's browser draws Chrome's own strip in its picture, this is the same for a Chrome sent as pictures of the page.
  // A tap on one chooses it; the browser is taken first when the person does not hold it (the view keeps the tab until it is theirs).
  const tabs = showsTabs(state.tabs) ? state.tabs : undefined;
  const chooseTab = (id: string) => {
    if (!handle) return;
    handle.chooseTab(id);
    if (!holds && canTake && !driving) onTake();
  };

  // The page follows this picture's shape for as long as this screen watches it, held or not, so it fills the stage and needs no zoom to read: told when
  // the frame settles (the stream keeps the last shape and sends it once the channel is open). Taking, handing back and a drop never change it. With the keyboard up the shape stays the one before it (the box isn't resized).
  // On the web and the desktop window the shape is the window's own: the side pane is a tall strip, and a box shaped like it comes out portrait where the
  // person's screen is landscape. A phone's picture area is the screen, so a phone sends its own.
  const windowShape = useWindowDimensions();
  // The stage's size, and the height it had before the device's keyboard took the bottom of the screen: the picture stays fitted to that and is cut off
  // (stage-geometry.ts: one place for what the layout measures, and nothing worked out from it feeds the layout back).
  const { size, raised, lifted, fitHeight, measure: setSize } = useStageGeometry(windowShape, KEYBOARD_EVENTS);
  // The phone may turn to landscape while a page is on this screen (the rest of the app stays upright): the page then has the whole width and the buttons stand
  // in a column beside it, and the shape told to the page follows (a wide one, which the extension lays the page out at).
  useLandscapeAllowed();
  // (a tablet or an unfolded foldable keeps the layout it has upright: the rail is a phone's. The screen, not the window, as for the turning itself.)
  const screen = Dimensions.get("screen");
  const landscape = Platform.OS !== "web" && usesRail(isLargeScreen(screen.width, screen.height), windowShape.width, windowShape.height);
  // The device's keyboard in landscape takes more than half of the screen's short side: everything that is not the stage folds away while it is up (the
  // status bar, the margins, the column's buttons and words), so the stage keeps all the height the keyboard leaves, and the picture pans to the field.
  const folded = chromeFolds(landscape, raised);
  const shapeW = Platform.OS === "web" ? windowShape.width : size.width;
  const shapeH = Platform.OS === "web" ? windowShape.height : lifted ? fitHeight : size.height;
  // (the callback is read from a ref: a new one each render must not re-tell the stage, which set the parent's state again and again)
  const stageTold = useRef(onStage);
  stageTold.current = onStage;
  useEffect(() => {
    if (shapeW >= 100 && shapeH >= 100) stageTold.current?.({ width: shapeW, height: shapeH });
  }, [shapeW, shapeH]);
  // The first shape goes at once: the cloud's stream keeps it and writes it the moment this view holds the browser (core/browser/neko.ts), so the box has
  // taken the shape as the picture first shows. Later changes (a turn, a window being dragged) wait a moment, so a drag is one write.
  const shapeSaid = useRef<unknown>(undefined);
  useEffect(() => {
    if (!handle || shapeW < 100 || shapeH < 100) return;
    if (shapeSaid.current !== handle) {
      shapeSaid.current = handle;
      handle.viewport(shapeW, shapeH);
      return;
    }
    const t = setTimeout(() => handle.viewport(shapeW, shapeH), 150);
    return () => clearTimeout(t);
  }, [handle, shapeW, shapeH]);

  // The device's keyboard comes up by itself when the page puts its focus in a field that takes text, and goes when the focus leaves one.
  const fieldFocus = state.focused;
  const focusSeq = state.focusSeq;
  // (each word from the box counts, so a tap into another tab's field brings the keyboard back though the focus was in a field before)
  useEffect(() => {
    if (driving) setKeyboard(fieldFocus);
  }, [driving, fieldFocus, focusSeq]);
  // The panel draws the picture alone, as wide as the box's own shape lets it stand in the area (a phone-shaped window is narrower than the panel while
  // it is only watched, and fills it once this view holds control and the box follows its shape): the area never changes between the two, only the picture.
  const frame = wide ? pictureSize(size, state.screen) : { width: size.width, height: size.height, ...(lifted ? { fitHeight } : {}) };
  const takeover = useTakeover({ frame, screen: state.screen, send });
  // Handed back, the picture is whole again: no zoom is left from the time the person had the page.
  const { driver } = takeover;
  useEffect(() => {
    if (!driving) driver.fit();
  }, [driving, driver]);
  // The device's keyboard took the bottom of the stage, and the picture stays the size it was, cut off by it: the place the person last touched (the field
  // the keyboard is for) is brought into what is left, on any shape of screen. When the keyboard goes the picture is whole again by itself.
  const strip = size.height;
  useEffect(() => {
    if (lifted && driving && strip > 0) driver.reveal();
  }, [lifted, driving, strip, driver]);
  // The page's own zoom (a pinch with Pan and zoom off) is Chrome's, kept for the site in the box's profile: it goes back to 100% as this view
  // lets go of the page, by the check, the X, Stop, or the screen leaving, so the next task's page isn't left zoomed.
  useEffect(
    () => () => {
      driver.resetPageZoom();
    },
    [driver],
  );
  const handBack = () => {
    driver.resetPageZoom();
    onHandBack();
  };
  const close = () => {
    driver.resetPageZoom();
    onClose();
  };
  const giveWay = onGiveWay
    ? () => {
        driver.resetPageZoom();
        onGiveWay();
      }
    : undefined;
  const stop = () => {
    driver.resetPageZoom();
    onStop();
  };

  // What the page copied is for the hold that copied it: with the hold gone, a text waiting for the person's tap goes too.
  useEffect(() => {
    if (!state.holdsControl) clearCopyNote();
  }, [state.holdsControl]);

  // A device clipboard with nothing on it dims Paste, where looking is silent (clipboard.ts).
  useEffect(() => {
    if (!driving || !mayProbeClipboard(Platform.OS)) return;
    let live = true;
    const look = () =>
      // whether it holds text, never the text itself: reading it would raise the system's paste notice every time
      void Clipboard.hasStringAsync()
        .then((has) => live && setDevice(has ? "text" : ""))
        .catch(() => live && setDevice("text"));
    look();
    const t = setInterval(look, 2000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [driving]);

  // Through the box's clipboard and the page's own paste, so a line break doesn't submit a form; typed as keys where this view holds nothing.
  const pasteText = (text: string) => {
    if (!text || !handle) return;
    if (holds) {
      handle.setClipboard(text);
      setTimeout(() => send(chord({ key: "v", ctrlKey: true }) ?? []), 200);
    } else {
      send(typed(text));
    }
  };
  const paste = async () => {
    const text = await Clipboard.getStringAsync().catch(() => "");
    setDevice((now) => clipboardAfterPaste(Platform.OS, now, text));
    pasteText(text);
  };

  const touchy = Platform.OS !== "web";
  // (the box hands the mouse over a moment after the person asks: until it has, the page takes no touch, and the header doesn't say it does)
  // (the title and Hand back come from the hold alone: the run held, or this view driving, so the title never flips to the task's own while Hand back is still shown)
  const shown = holdShown(state, driving, heldNow);
  const heldTitle = holdTitle(state, driving, heldNow);
  const places = heldTitle ?? title;
  // (where the title says the hold, the second line names the task and its site and does not say it again; a hold this view is not driving, after a reload, reads like one it is)
  const titled = heldTitle !== undefined;
  // which browser this is, drawn from what the device verified and never from the cloud's words (see header.ts): it is the header's line, not a caption over the page
  const sub = headerSub({ sealedTo: state.sealedTo, chrome, vaultLine, driving: titled, domain, status, unnamed, task: title });
  // (the phone's header keeps the device phrase whole and cuts the site: HeaderSub; any other line is plain words)
  const subParts = vaultLine !== undefined && !titled ? undefined : headerParts({ sealedTo: state.sealedTo, chrome, driving: titled, domain, status });
  // the news (a take that gave nothing, control that moved, Sylo has the browser again, another screen holds it) is whole words in a band of its own: never cut to the header's width
  const note = takeoverNote({ notice, movedAway: state.movedAway, tookBack: state.tookBack, elsewhere: elsewhere && !driving && !heldNow, sylo });
  const where = chrome ?? unnamed ?? browserName(sylo);
  const label = domain ? t`Live view of ${where} on ${domain}` : t`Live view of ${where}`;

  // (what the page copied reaches this device's clipboard by itself; the note says so, and offers the tap a web page needs)
  const keyboardField = (
    <>
      <CopiedNote />
      <ProxyKeyboard
        open={driving && (keyboard || !touchy)}
        raise={nudge}
        active={driving}
        send={send}
        paste={pasteText}
        onZoom={() => driver.zoomedByKey()}
        onClosed={() => setKeyboard(false)}
      />
    </>
  );

  const tools = (
    <>
      {touchy || narrow ? (
        <Tool
          label={t`Keyboard`}
          glyph={KEYBOARD}
          on={keyboard}
          onPress={() => {
            setKeyboard((on) => !on);
            setNudge((n) => n + 1);
          }}
        />
      ) : null}
      <Tool label={t`Pan and zoom`} glyph={PAN} on={takeover.panning} onPress={() => takeover.setPanning(!takeover.panning)} />
      <Tool label={t`Copy`} glyph={COPY} onPress={() => send(chord({ key: "c", ctrlKey: true }) ?? [])} />
      <Tool label={t`Paste`} glyph={PASTE} dim={!device} onPress={() => void paste()} />
    </>
  );

  // (iOS shows a Modal upright unless told it may turn: on a phone turned to landscape here, Stop would turn the screen back upright)
  const dialog = (
    <Modal
      transparent
      visible={confirm}
      animationType="fade"
      onRequestClose={() => setConfirm(false)}
      statusBarTranslucent
      supportedOrientations={["portrait", "landscape"]}
    >
      <View style={styles.modal}>
        <ModalBackdrop onPress={() => setConfirm(false)} style={{ backgroundColor: "rgba(0,0,0,0.6)" }} />
        <View style={[styles.dialog, { backgroundColor: DIALOG }]} accessibilityViewIsModal>
          <Text variant="headline" align="center" accessibilityRole="header" style={styles.onDark}>
            <Trans>Stop this task?</Trans>
          </Text>
          <Text variant="subheadline" align="center" style={styles.dim}>
            <Trans>{sylo} stops here. Nothing else changes.</Trans>
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t`Stop the task`}
            onPress={() => {
              haptic("commit");
              setConfirm(false);
              stop();
            }}
            style={[styles.danger, { backgroundColor: DANGER }]}
          >
            <Text variant="headline" style={styles.dangerText}>
              <Trans>Stop the task</Trans>
            </Text>
          </Pressable>
          <Pill label={t`Cancel`} height={44} onPress={() => setConfirm(false)} />
        </View>
      </View>
    </Modal>
  );

  // A wide window: the panel on the right, the chat left as it was. The picture is fitted whole (bars where the shapes differ), and the box's
  // window follows the panel's shape only once this view holds control, as on the phone.
  if (wide) {
    return (
      <View style={styles.wide} pointerEvents="box-none">
        {/* the right side panel holds it as it holds a file or a task; Escape stays the page's, which the person may be driving */}
        <SidePanel
          label={chrome ?? unnamed ?? browserName(sylo)}
          kind="browser"
          surface="none"
          closesOnEscape={false}
          takeFocus={false}
          onDismiss={close}
          onGiveWay={giveWay}
        >
          <TakeoverPanel
            width={panelWidth}
            title={places}
            sub={sub}
            live={live}
            driving={driving && state.tookBack !== true}
            held={heldNow}
            stoppable={stoppable}
            sylo={sylo}
            pasteDim={!device}
            canTake={canTake}
            takeLabel={switching ? t`Take control` : takeLabel}
            takeHint={takeHint}
            handBackHint={t`Hands “${title}” back to ${sylo}`}
            note={note}
            onTake={takePress}
            onDone={handBack}
            onClose={close}
            onStop={() => setConfirm(true)}
            onCopy={() => send(chord({ key: "c", ctrlKey: true }) ?? [])}
            onPaste={() => void paste()}
            onPicture={setSize}
            strip={tabs === undefined ? undefined : <TabStrip tabs={tabs} holds={holds} palette={palette} onChoose={chooseTab} />}
          >
            <TakeoverStage
              state={state}
              takeover={takeover}
              frame={frame}
              driving={driving}
              label={label}
              backdrop="#000000"
              radius={12}
              sized
              onWatch={onWatch ?? handle?.watch}
              onSwitch={onSwitch}
              otherTitle={otherTitle}
              queued={waiting}
              needsYou={needsYou}
              needsWhat={needsWhat}
              onLive={setLive}
              onFramed={setFramed}
              palette={palette}
              still={still}
              kept={kept}
            />
            {keyboardField}
          </TakeoverPanel>
        </SidePanel>
        {dialog}
      </View>
    );
  }

  // A phone turned to landscape: the page takes the left, whole, and the header's close and words and the footer's buttons stand in a column at its right.
  if (landscape) {
    return (
      <View style={[styles.root, { backgroundColor: PANEL.page }]}>
        <StatusBar style="light" hidden={folded} />
        {/* the keyboard's padding is the library's own (it sets the bottom padding of this view and nothing set on it stays), so the insets are on the view inside */}
        <KeyboardAvoidingView behavior="padding" style={styles.root}>
          <View
            style={[
              styles.root,
              styles.row,
              {
                paddingLeft: Math.max(insets.left, PICTURE_MARGIN),
                paddingRight: Math.max(insets.right, MARGIN),
                paddingTop: folded ? 0 : Math.max(insets.top, RAIL_EDGE),
                paddingBottom: folded ? 0 : Math.max(insets.bottom, RAIL_EDGE),
              },
            ]}
          >
            <View style={styles.fill}>
              {tabs === undefined ? null : <TabStrip tabs={tabs} holds={holds} palette={PANEL} onChoose={chooseTab} />}
              <View
                style={styles.fill}
                onLayout={(e) => setSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
                testID="takeover-landscape-stage"
              >
                <TakeoverStage
                  state={state}
                  takeover={takeover}
                  frame={frame}
                  driving={driving}
                  label={label}
                  onWatch={onWatch ?? handle?.watch}
                  onSwitch={onSwitch}
                  otherTitle={otherTitle}
                  queued={waiting}
                  needsYou={needsYou}
                  needsWhat={needsWhat}
                  onLive={setLive}
                  onFramed={setFramed}
                  still={still}
                  kept={kept}
                />
                {keyboardField}
              </View>
            </View>
            {/* the column keeps its width while the device's keyboard is up, so the page is not laid out again for it, and holds nothing then (`folded`): Back puts the keyboard away */}
            <ScrollView
              style={styles.rail}
              contentContainerStyle={styles.railContent}
              showsVerticalScrollIndicator={false}
              bounces={false}
              testID="takeover-landscape-rail"
            >
              {folded ? null : (
                <>
                  <View style={styles.railTop}>
                    <RoundButton glyph={CLOSE} label={driving ? t`Hand back and close` : t`Close`} onPress={close} haptic={driving ? "commit" : "select"} />
                    <View style={styles.subRow}>{live ? <LiveMark ink={PANEL.text} fill={PANEL.tonal} /> : null}</View>
                    <Text variant="subheadline" maxFontSizeMultiplier={1.3} accessibilityRole="header" style={styles.onDark}>
                      {places}
                    </Text>
                    <Text variant="footnote" maxFontSizeMultiplier={1.3} style={styles.dim}>
                      {sub}
                    </Text>
                    {note === undefined ? null : <HoldNote text={note} ink={PANEL.text} fill={PANEL.tonal} />}
                  </View>
                  <View style={styles.railBottom}>
                    {shown ? (
                      <Pill compact label={t`Hand back`} accessibilityLabel={t`Hand back “${title}” to ${sylo}`} height={44} onPress={handBack} />
                    ) : null}
                    {!driving && canTake ? <Pill compact label={takeLabel} primary height={44} onPress={takePress} hint={takeHint} /> : null}
                    {stoppable ? <Pill compact label={t`Stop task`} height={44} onPress={() => setConfirm(true)} /> : null}
                    {driving ? <View style={[styles.railTools, { backgroundColor: PANEL.tonal }]}>{tools}</View> : null}
                  </View>
                </>
              )}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
        {dialog}
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: PANEL.page }]}>
      <StatusBar style="light" />
      <KeyboardAvoidingView behavior="padding" style={styles.root}>
        <View style={[styles.column, { paddingTop: insets.top + 8, paddingBottom: PICTURE_GAP }]}>
          <View style={styles.header}>
            <RoundButton glyph={CLOSE} label={driving ? t`Hand back and close` : t`Close`} onPress={close} haptic={driving ? "commit" : "select"} />
            <View style={styles.titles} pointerEvents="none">
              <Text variant="headline" align="center" maxFontSizeMultiplier={1.4} accessibilityRole="header" style={styles.onDark}>
                {places}
              </Text>
              <View style={styles.subRow}>
                {live ? <LiveMark ink={PANEL.text} fill={PANEL.tonal} /> : null}
                {subParts !== undefined ? (
                  <HeaderSub parts={subParts} ink={PANEL.dim} />
                ) : (
                  <Text variant="footnote" align="center" maxFontSizeMultiplier={1.4} style={[styles.dim, styles.subText]}>
                    {sub}
                  </Text>
                )}
              </View>
            </View>
            <View style={styles.hit}>
              {shown ? <Pill label={t`Hand back`} accessibilityLabel={t`Hand back “${title}” to ${sylo}`} height={48} onPress={handBack} /> : null}
            </View>
          </View>
          {note === undefined ? null : <HoldNote text={note} ink={PANEL.text} fill={PANEL.tonal} />}
        </View>

        {tabs === undefined ? null : <TabStrip tabs={tabs} holds={holds} palette={PANEL} onChoose={chooseTab} />}
        <View
          style={[styles.column, styles.fill, { paddingHorizontal: PICTURE_MARGIN, paddingBottom: PICTURE_BOTTOM }]}
          onLayout={(e) => setSize({ width: e.nativeEvent.layout.width - 2 * PICTURE_MARGIN, height: e.nativeEvent.layout.height - PICTURE_BOTTOM })}
        >
          <TakeoverStage
            state={state}
            takeover={takeover}
            frame={frame}
            driving={driving}
            label={label}
            onWatch={onWatch ?? handle?.watch}
            onSwitch={onSwitch}
            otherTitle={otherTitle}
            queued={waiting}
            needsYou={needsYou}
            needsWhat={needsWhat}
            onLive={setLive}
            onFramed={setFramed}
            still={still}
            kept={kept}
          />
          {keyboardField}
        </View>

        <View style={[styles.column, styles.footer, { paddingBottom: raised ? 8 : insets.bottom + 16 }]}>
          {stoppable ? (
            <View key={driving ? "short" : "full"} style={driving ? styles.stopShort : styles.fill}>
              <Pill label={t`Stop task`} onPress={() => setConfirm(true)} />
            </View>
          ) : null}
          {driving ? (
            <View style={[styles.toolbar, { backgroundColor: PANEL.tonal }]}>{tools}</View>
          ) : !canTake ? null : (
            <View key="take" style={styles.fill}>
              <Pill label={takeLabel} primary onPress={takePress} hint={takeHint} />
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
      {dialog}
    </View>
  );
}

/** The header's round button: a dark grey 48 dp circle with a white glyph. */
function RoundButton({
  glyph,
  label,
  onPress,
  haptic: kind,
}: {
  glyph: SymbolViewProps["name"];
  label: string;
  onPress: () => void;
  haptic: "select" | "commit";
}) {
  return (
    <PressableScale onPress={onPress} haptic={kind} pressScale="pressSmall" accessibilityRole="button" accessibilityLabel={label} style={styles.round}>
      <SymbolView name={glyph} size={20} weight="semibold" tintColor={PANEL.text} />
    </PressableScale>
  );
}

/** One of the toolbar's four buttons: its glyph alone (it says its name to a screen reader), lit while it is on. */
function Tool({ label, glyph, on, dim, onPress }: { label: string; glyph: SymbolViewProps["name"]; on?: boolean; dim?: boolean; onPress: () => void }) {
  const tint = dim ? "#5C5D5F" : on ? PANEL.text : PANEL.dim;
  return (
    <PressableScale
      onPress={dim ? undefined : onPress}
      disabled={dim}
      haptic={dim ? undefined : "select"}
      pressScale="pressSmall"
      accessibilityLabel={label}
      accessibilityState={on === undefined ? undefined : { selected: on }}
      style={styles.tool}
    >
      <SymbolView name={glyph} size={24} weight={on ? "semibold" : "regular"} tintColor={tint} />
    </PressableScale>
  );
}

/** The Stop dialog's face and its red: dark like the rest. */
const DIALOG = "#202123";
const DANGER = "#E5484D";

const styles = StyleSheet.create({
  root: { flex: 1 },
  onDark: { color: PANEL.text },
  dim: { color: PANEL.dim },
  round: { width: 48, height: 48, borderRadius: 24, backgroundColor: PANEL.tonal, alignItems: "center", justifyContent: "center" },
  // the wide window's layer: the chat shows through to the left of the panel
  wide: { flex: 1, flexDirection: "row", justifyContent: "flex-end" },
  fill: { flex: 1 },
  row: { flexDirection: "row", gap: PICTURE_MARGIN },
  // the landscape column beside the page: the close and the words above, the buttons below
  rail: { width: RAIL, flexGrow: 0 },
  railContent: { flexGrow: 1, justifyContent: "space-between", gap: 12 },
  railTop: { gap: 6, alignItems: "flex-start" },
  railBottom: { gap: 8 },
  railTools: {
    width: 100,
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    padding: 2,
    borderRadius: 28,
    borderCurve: "continuous",
  },
  column: { width: "100%", maxWidth: COLUMN, alignSelf: "center" },
  header: { flexDirection: "row", alignItems: "center", minHeight: 56, paddingHorizontal: MARGIN },
  titles: { flex: 1, alignItems: "center", paddingHorizontal: 8 },
  subRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, maxWidth: "100%" },
  subText: { flexShrink: 1 },
  // the right of the header: the close button's width at least, and as wide as the words "Hand back" when they show
  hit: { minWidth: layout.hit, alignItems: "flex-end" },
  footer: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: MARGIN },
  stopShort: { flexShrink: 0, minWidth: 112 },
  toolbar: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 1,
    paddingHorizontal: 4,
    borderRadius: radius.full,
    borderCurve: "continuous",
    minHeight: layout.control,
  },
  tool: { width: 48, height: 48, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  modal: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  dialog: { width: "100%", maxWidth: 284, gap: 12, padding: 24, borderRadius: 18, borderCurve: "continuous" },
  danger: { minHeight: 44, borderRadius: radius.full, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  dangerText: { color: "#FFFFFF", textAlign: "center", flexShrink: 0 },
});
