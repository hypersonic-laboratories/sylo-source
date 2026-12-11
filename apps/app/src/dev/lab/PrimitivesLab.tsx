/**
 * The lab's galleries for the primitives that had none (dev only): every state of the controls
 * (`ControlsGallery`, under section=ui) and of the moving pieces (`MotionGallery`, under section=fx),
 * so each one can be judged on its own, in both themes, at AX5, under Reduce Motion and Reduce
 * Transparency, without finding a screen that happens to show it.
 *
 *   /lab?section=ui&only=code          // one block alone at the top (`only` = the block's id)
 *   /lab?section=fx&only=beam-tall     // a card taller than a Metal texture at 3× (the comet stays)
 *   /lab?section=fx&autoplay=1         // numbers roll, marks resolve, lines swap, text streams
 *
 * Block ids: ui · button-states, icon-buttons, code, slide, swap, toast, banner, discs, clay-objects, swipe;
 * fx · status, steps, ink, rolling, pulse, typing, streaming, shield, beam-tall.
 */
import { type ReactNode, useEffect, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";

import { ease, layout, material, ms, radius, useTheme } from "@/design";
import type { KindGlyphId } from "@/design/glyphs/sylo-kinds";
import { ThingMark } from "@/features/things/ThingMark";
import { Beam, InkSettle, PodPulse, RollingNumber, ShieldTrace, Sky, StatusLine, StepMark, type StepMarkState, StreamingText, TypingWave } from "@/fx";
import type { PodPulseState } from "@/fx/PodPulse";
import { Button, DiscStack, GlassIconButton, KindDisc, LetterDisc, SwipeGroup, SwipeRow, Text } from "@/ui";
import { BackButton } from "@/ui/BackButton";
import { Banner } from "@/ui/Banner";
import { CodeField, type CodeStatus } from "@/ui/CodeField";
import { KeyholeShield } from "@/ui/KeyholeShield";
import { type SlidePhase, SlideToApprove, slideDev } from "@/ui/SlideToApprove";
import { SwapButton } from "@/ui/SwapButton";
import { Toast } from "@/ui/Toast";
import { WaxSeal } from "@/ui/WaxSeal";
import { useFontScale } from "../../ui/useFontScale";
import { Caption, Card, Row, Section } from "./LabKit";

/** Render a block when no `only` is set, or when it is the one asked for. */
export function Pick({ id, only, children }: { id: string; only?: string; children: ReactNode }) {
  if (only && only !== id) return null;
  return <>{children}</>;
}

// ───────────────────────────────────────── controls (section=ui)

export function ControlsGallery({ only, autoplay }: { only?: string; autoplay: boolean }) {
  return (
    <>
      <Pick id="button-states" only={only}>
        <ButtonStates />
      </Pick>
      <Pick id="icon-buttons" only={only}>
        <IconButtons />
      </Pick>
      <Pick id="code" only={only}>
        <CodeFields autoplay={autoplay} />
      </Pick>
      <Pick id="slide" only={only}>
        <Slide autoplay={autoplay} />
      </Pick>
      <Pick id="swap" only={only}>
        <Swap autoplay={autoplay} />
      </Pick>
      <Pick id="toast" only={only}>
        <Toasts />
      </Pick>
      <Pick id="banner" only={only}>
        <Banners autoplay={autoplay} />
      </Pick>
      <Pick id="discs" only={only}>
        <Discs />
      </Pick>
      <Pick id="clay-objects" only={only}>
        <ClayObjects autoplay={autoplay} />
      </Pick>
      <Pick id="swipe" only={only}>
        <Swipes />
      </Pick>
    </>
  );
}

function ButtonStates() {
  const [busy, setBusy] = useState(true);
  return (
    <Section
      title="Button · states"
      note="busy keeps its label and width · dimmed still answers (validate on submit) · disabled · a long label (wraps at accessibility sizes)"
    >
      <View style={styles.stack}>
        <Button label="Save and sign in" loading={busy} onPress={() => setBusy((b) => !b)} />
        <Button variant="secondary" label="Use a different card" loading={busy} onPress={() => setBusy((b) => !b)} />
        <Button label="Continue" dimmed />
        <Button variant="deep" label="Make my keys" disabled />
        <Button label="Apply to fix the pagination in both files" />
        {/* a pair a caller keeps equal (the taller one's height on both, `minHeight`) */}
        <View style={styles.pair}>
          <Button label="Take control" minHeight={96} style={styles.pairItem} />
          <Button variant="secondary" label="Not now" haptic={null} loading={busy} minHeight={96} style={styles.pairItem} />
        </View>
        <Row>
          <Button block={false} label="Add" />
          <Button block={false} variant="secondary" label="Cancel" />
          <Button block={false} variant="ghost" label="Not now" haptic={null} />
        </Row>
      </View>
    </Section>
  );
}

function IconButtons() {
  return (
    <Section
      title="Icon buttons"
      note="BackButton and GlassIconButton: 44 pt glass circles, one glyph each, over moving page text; opaque under Reduce Transparency"
    >
      <View style={styles.glassStage}>
        <Sky intensity="panel" moving={false} />
        {/* page text under the chrome, as a header button meets a scrolling transcript */}
        <Text variant="body.long" color="secondary" style={styles.underText}>
          Tell your bank you’ll be in Portugal from the 12th to the 15th, so your card isn’t stopped at the airport. Check in on October 11.
        </Text>
        <Row style={styles.iconRow}>
          <BackButton onPress={() => {}} />
          <GlassIconButton symbol="square.and.pencil" fallback="edit" label="New chat" onPress={() => {}} />
          <GlassIconButton symbol="gearshape" fallback="settings" label="Settings" onPress={() => {}} />
          <GlassIconButton symbol="xmark" fallback="close" label="Close" onPress={() => {}} />
          <GlassIconButton symbol="arrow.down" fallback="arrow_downward" label="Jump to latest" onPress={() => {}} />
        </Row>
      </View>
    </Section>
  );
}

const CODE_STATES: { status: CodeStatus; value: string; focus: boolean; caption: string }[] = [
  { status: "idle", value: "", focus: true, caption: "empty, focused (caret)" },
  { status: "idle", value: "482", focus: true, caption: "3 of 6" },
  { status: "checking", value: "482913", focus: false, caption: "checking" },
  { status: "wrong", value: "482913", focus: false, caption: "wrong (shake, digits fall)" },
  { status: "right", value: "482913", focus: false, caption: "right (outlines draw in mint)" },
];

function CodeFields({ autoplay }: { autoplay: boolean }) {
  const { width } = useWindowDimensions();
  const w = Math.min(width, layout.chatColumn) - 32 - 32;
  // autoplay: the live field types, goes wrong, then right
  const [live, setLive] = useState<{ value: string; status: CodeStatus }>({ value: "", status: "idle" });
  useEffect(() => {
    if (!autoplay) return;
    // typed one by one, wrong (shake, fall), cleared, pasted (40 ms stagger), right (mint): every 6 s
    const steps: [number, { value: string; status: CodeStatus }][] = [
      [600, { value: "4", status: "idle" }],
      [900, { value: "48", status: "idle" }],
      [1200, { value: "482", status: "idle" }],
      [1500, { value: "482913", status: "idle" }],
      [1800, { value: "482913", status: "wrong" }],
      [2600, { value: "", status: "idle" }],
      [3400, { value: "135790", status: "idle" }],
      [3800, { value: "135790", status: "right" }],
      [5600, { value: "", status: "idle" }],
    ];
    const run = () => steps.map(([at, st]) => setTimeout(() => setLive(st), at));
    let ts = run();
    const loop = setInterval(() => {
      ts = run();
    }, 6000);
    return () => {
      clearInterval(loop);
      ts.forEach(clearTimeout);
    };
  }, [autoplay]);
  return (
    <Section title="CodeField" note="six wells, one hidden input · roll in on settle · caret steps · wrong shakes · right draws mint">
      <Card>
        {autoplay ? (
          <View style={styles.codeCell}>
            <CodeField value={live.value} onChangeText={() => {}} width={w} status={live.status} forceFocus />
            <Caption>live (autoplay)</Caption>
          </View>
        ) : null}
        {CODE_STATES.map((s) => (
          <View key={s.caption} style={styles.codeCell}>
            {/* editable: the focus ring and caret only show on a field that can take the code */}
            <CodeField value={s.value} onChangeText={() => {}} width={w} status={s.status} forceFocus={s.focus} />
            <Caption>{s.caption}</Caption>
          </View>
        ))}
      </Card>
    </Section>
  );
}

function Slide({ autoplay }: { autoplay: boolean }) {
  const { width } = useWindowDimensions();
  const progress = useSharedValue(0);
  const [phase, setPhase] = useState<SlidePhase>("idle");
  const [key, setKey] = useState(0);
  // autoplay: a slide that's approved, a fresh card, a slide whose check fails, a short slide; every 12 s
  useEffect(() => {
    if (!autoplay) return;
    const beats: [number, () => void][] = [
      [800, () => slideDev.run("success")],
      [4400, () => setKey((k) => k + 1)],
      [5200, () => slideDev.run("fail")],
      [9000, () => slideDev.run("short")],
    ];
    const run = () => beats.map(([at, f]) => setTimeout(f, at));
    let ts = run();
    const loop = setInterval(() => {
      setKey((k) => k + 1);
      ts = run();
    }, 12000);
    return () => {
      clearInterval(loop);
      ts.forEach(clearTimeout);
    };
  }, [autoplay]);
  const shieldW = Math.min(width, layout.chatColumn) - 32 - 32;
  return (
    <Section title="SlideToApprove" note="track 60 · thumb 52 · arms at 92% (the keyhole turns) · checking · done sweeps · failed shakes">
      <Card>
        {/* the approval card's own caps (1.2): the shield is a fixed shape around the amount */}
        <ShieldTrace width={shieldW} height={94} progress={progress}>
          <Text variant="numeric.display" maxFontSizeMultiplier={1.2} style={styles.amount}>
            $620.00
          </Text>
          <Text variant="footnote" color="secondary" maxFontSizeMultiplier={1.2}>
            TAP 1331 · Lisbon · Oct 12
          </Text>
        </ShieldTrace>
        <SlideToApprove key={key} label="Slide to pay $620" progress={progress} reason="Pay $620 on flytap.com" onApproved={() => {}} onPhase={setPhase} />
        <Caption>phase: {phase}</Caption>
      </Card>
      <Row>
        <Button block={false} variant="secondary" label="Slide" onPress={() => slideDev.run("success")} />
        <Button block={false} variant="secondary" label="Fail" onPress={() => slideDev.run("fail")} />
        <Button block={false} variant="secondary" label="Short" onPress={() => slideDev.run("short")} />
        <Button block={false} variant="ghost" label="Reset" haptic={null} onPress={() => setKey((k) => k + 1)} />
      </Row>
    </Section>
  );
}

function Swap({ autoplay }: { autoplay: boolean }) {
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!autoplay) return;
    const id = setInterval(() => setRevealed((r) => !r), 1800);
    return () => clearInterval(id);
  }, [autoplay]);
  return (
    <Section title="SwapButton" note="the verb changes in place: old label rises −4 and fades, the new one rises from +4 after 50 ms">
      <SwapButton label={revealed ? "Continue" : "Call me Sylo"} swapKey={revealed ? "continue" : "call"} onPress={() => setRevealed((r) => !r)} />
    </Section>
  );
}

function Toasts() {
  // two toasts stacked in a stage that grows with the text size (each is absolute in its parent)
  const fontScale = useFontScale();
  const lane = 24 + 70 * fontScale;
  const [note, setNote] = useState<string | null>("Saved to Mepedia");
  const [undo, setUndo] = useState<string | null>("Archived 3 emails");
  return (
    <Section title="Toast" note="350 in / 250 out, 16 pt rise · ≥ 5 s, 6 s with an action (30 s under VoiceOver) · paused while touched">
      <View style={{ height: 16 + lane * 2 }}>
        {/* held for a look (dev `life`); "Show again" replays the entrance */}
        <Toast message={note} onDone={() => setNote(null)} bottom={16 + lane} symbol="checkmark.circle" life={600000} />
        <Toast message={undo} onDone={() => setUndo(null)} bottom={16} action={{ label: "Undo", onPress: () => {} }} life={600000} />
      </View>
      <Row>
        <Button
          block={false}
          variant="secondary"
          label="Show again"
          onPress={() => {
            setNote(`Saved to Mepedia · ${Date.now() % 100}`);
            setUndo(`Archived 3 emails · ${Date.now() % 100}`);
          }}
        />
      </Row>
    </Section>
  );
}

function Banners({ autoplay }: { autoplay: boolean }) {
  const [shown, setShown] = useState(autoplay);
  const [taps, setTaps] = useState(0);
  return (
    <Section
      title="Banner"
      note="260 in / 200 out, stays 4 s (8 s under a screen reader) · tap opens, swipe up dismisses, sideways does nothing · Reduce Motion: a crossfade"
    >
      {shown ? (
        <Banner
          label="Done"
          title="Compare phone plans"
          mark={<ThingMark state="done" size={24} />}
          onPress={() => setTaps((n) => n + 1)}
          onDone={() => setShown(false)}
          life={autoplay ? undefined : 600000}
        />
      ) : null}
      <Row>
        <Button block={false} variant="secondary" label={shown ? "Showing" : "Show banner"} disabled={shown} onPress={() => setShown(true)} />
      </Row>
      <Caption>{taps === 0 ? "No tap yet" : `Tapped ${taps}`}</Caption>
    </Section>
  );
}

const KINDS: KindGlyphId[] = ["flight", "dining", "receipt", "tooth", "home", "paw", "calendar", "envelope"];

function Discs() {
  const { colors } = useTheme();
  return (
    <Section title="Discs" note="LetterDisc (a source, never a favicon) and KindDisc (what a row is about) at 16 · 24 · 32 · 40; DiscStack overlaps by 6">
      <Card>
        <Row style={styles.discRow}>
          {[16, 24, 32, 40].map((s) => (
            <View key={s} style={styles.discCell}>
              <LetterDisc domain="aircanada.com" size={s} />
              <Caption>{s}</Caption>
            </View>
          ))}
          <View style={styles.discCell}>
            <DiscStack domains={["tap.pt", "aircanada.com", "skyscanner.net", "kayak.com"]} ring={colors.bg.surface} />
            <Caption>stack</Caption>
          </View>
        </Row>
        <Row style={styles.discRow}>
          {[24, 32, 40].map((s) => (
            <View key={s} style={styles.discCell}>
              <KindDisc kind="passport" size={s} />
              <Caption>{s}</Caption>
            </View>
          ))}
        </Row>
        <Row style={styles.discRow}>
          {KINDS.map((k) => (
            <KindDisc key={k} kind={k} size={32} />
          ))}
        </Row>
      </Card>
    </Section>
  );
}

function ClayObjects({ autoplay }: { autoplay: boolean }) {
  const turn = useSharedValue(0);
  useEffect(() => {
    if (!autoplay) return;
    turn.set(
      withRepeat(withSequence(withTiming(1, { duration: ms(400), easing: ease.out }), withTiming(0, { duration: ms(400), easing: ease.out })), -1, false),
    );
  }, [autoplay, turn]);
  return (
    <Section title="Clay objects" note="WaxSeal (drawn, seeded wobble) · KeyholeShield (the slide's thumb; the keyhole turns 90° when it arms)">
      <Card>
        <Row style={styles.discRow}>
          <WaxSeal size={56} />
          <WaxSeal size={40} />
          <View style={[styles.thumb, { backgroundColor: material.clay.white }]}>
            <KeyholeShield size={32} turn={turn} />
          </View>
          <KeyholeShield size={48} />
        </Row>
      </Card>
    </Section>
  );
}

function Swipes() {
  const { colors } = useTheme();
  const rows = [
    { id: "a", time: "12 PM", title: "Check aircanada.com for the refund" },
    { id: "b", time: "3 PM", title: "Pick up the passport photos" },
  ];
  return (
    <Section
      title="SwipeRow"
      note="short swipe opens an 84 pt tile · past half the row the tile rides and letting go acts · web: the actions show on hover or focus"
    >
      <SwipeGroup>
        {rows.map((r, i) => (
          <SwipeRow
            key={r.id}
            dev={i === 0 ? "open-end" : undefined}
            leading={{ key: "check", label: "Check now", icon: { ios: "arrow.clockwise", android: "refresh", web: "refresh" }, tone: "you", run: () => {} }}
            trailing={{ key: "skip", label: "Skip", icon: { ios: "forward.end", android: "skip_next", web: "skip_next" }, run: () => {} }}
          >
            <View style={[styles.swipeRow, { backgroundColor: colors.bg.canvas }]}>
              <Text variant="subheadline" color="tertiary" style={styles.tabular}>
                {r.time}
              </Text>
              <Text variant="body" numberOfLines={1} style={styles.flex}>
                {r.title}
              </Text>
            </View>
          </SwipeRow>
        ))}
      </SwipeGroup>
    </Section>
  );
}

// ───────────────────────────────────────── motion (section=fx)

export function MotionGallery({ only, autoplay }: { only?: string; autoplay: boolean }) {
  return (
    <>
      <Pick id="status" only={only}>
        <Status autoplay={autoplay} />
      </Pick>
      <Pick id="steps" only={only}>
        <Steps autoplay={autoplay} />
      </Pick>
      <Pick id="ink" only={only}>
        <Ink autoplay={autoplay} />
      </Pick>
      <Pick id="rolling" only={only}>
        <Rolling autoplay={autoplay} />
      </Pick>
      <Pick id="pulse" only={only}>
        <Pulses />
      </Pick>
      <Pick id="typing" only={only}>
        <Section title="TypingWave" note="before the first event of a turn only · a soft pulse in opacity under Reduce Motion">
          <Card>
            <TypingWave />
          </Card>
        </Section>
      </Pick>
      <Pick id="streaming" only={only}>
        <Streaming autoplay={autoplay} />
      </Pick>
      <Pick id="tables" only={only}>
        <Tables />
      </Pick>
      <Pick id="shield" only={only}>
        <Shield />
      </Pick>
      {/* only on request: a card this tall makes the page 3,000 pt longer */}
      {only === "beam-tall" ? <BeamTall /> : null}
    </>
  );
}

const TABLES = [
  '| | iPhone 17 | Pixel 10 |\n|---|---|---|\n| Rear setup | Dual "Fusion" cameras | Triple: main, ultrawide, 5x tele |\n| Main | 48MP, 26mm, f/1.6, sensor-shift OIS | 48MP, 25mm, f/1.7, OIS |\n| Ultrawide | 48MP, 13mm, f/2.2 | 13MP, 120 degrees |\n| Zoom range | 2x in / 2x out (4x range), digital up to 10x | 0.5x to 5x optical-quality, Super Res Zoom to 20x |',
  "| Spec | iPhone 17 |\n|---|---|\n| Front camera | 18MP Center Stage, f/1.9, autofocus |\n| Macro | 48MP macro photography via the ultrawide |\n| Video (rear) | 4K Dolby Vision up to 60 fps |",
  "| Model | Main | Ultra | Tele | Front |\n|---|---|---|---|---|\n| iPhone 17 | 48MP | 48MP | none | 18MP |\n| Pixel 10 | 48MP | 13MP | 10.8MP | 10.5MP |",
  "| Camera | Resolution | Stabilization | Photography | Connectivity |\n|---|---|---|---|---|\n| iPhone 17 | 48MP main | Sensor-shift | Photonic Engine | Wi-Fi 7 |\n| Pixel 10 | 50MP main | Optical + electronic | Computational | Wi-Fi 7 |",
];

/** The chat column's tables at every shape: two columns, three, five that fit and five that scroll. */
function Tables() {
  const { colors } = useTheme();
  return (
    <Section title="Tables" note="markdown tables share the column's width and wrap; only a table that cannot fit scrolls, with a fade at the edge">
      <View style={styles.tables}>
        {TABLES.map((t) => (
          <StreamingText key={t} text={t} streaming={false} veil={colors.bg.canvas} />
        ))}
      </View>
    </Section>
  );
}

const STATUS_LINES = ["Reading opentable.com…", "Checking your calendar…", "Comparing 3 tables for Friday…"];

function Status({ autoplay }: { autoplay: boolean }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!autoplay) return;
    const id = setInterval(() => setI((n) => (n + 1) % STATUS_LINES.length), 2400);
    return () => clearInterval(id);
  }, [autoplay]);
  return (
    <Section title="StatusLine" note="holds ≥ 2 s · the old line rises −8 and fades, the new one rises from +8 after 50 ms · shimmer only for the loop owner">
      <Card>
        <StatusLine text={STATUS_LINES[i]} shimmer variant="subheadline.strong" color="secondary" align="start" announce={false} />
        <StatusLine text={STATUS_LINES[(i + 1) % STATUS_LINES.length]} variant="caption" color="tertiary" align="start" announce={false} />
      </Card>
      <Button variant="secondary" label="Next line" onPress={() => setI((n) => (n + 1) % STATUS_LINES.length)} />
    </Section>
  );
}

const MARKS: { state: StepMarkState; fresh?: boolean; caption: string }[] = [
  { state: "running", fresh: true, caption: "arrives" },
  { state: "running", caption: "running" },
  { state: "done", caption: "done" },
  { state: "failed", caption: "failed" },
  { state: "declined", caption: "declined" },
];

function Steps({ autoplay }: { autoplay: boolean }) {
  const [cycle, setCycle] = useState<StepMarkState>("running");
  useEffect(() => {
    if (!autoplay) return;
    const order: StepMarkState[] = ["running", "done", "running", "failed"];
    let k = 0;
    const id = setInterval(() => setCycle(order[++k % order.length]), 1600);
    return () => clearInterval(id);
  }, [autoplay]);
  return (
    <Section title="StepMark" note="dashed ring → spinning arc (1.1 s) → self-drawn check (240 ms) · a cross on failure · a dash when you said no">
      <Card>
        <Row style={styles.marks}>
          {MARKS.map((m) => (
            <View key={m.caption} style={styles.markCell}>
              <StepMark state={m.state} fresh={m.fresh} />
              <Caption>{m.caption}</Caption>
            </View>
          ))}
          <View style={styles.markCell}>
            <StepMark state={cycle} />
            <Caption>cycles</Caption>
          </View>
        </Row>
      </Card>
    </Section>
  );
}

function Ink({ autoplay }: { autoplay: boolean }) {
  const [play, setPlay] = useState(0);
  useEffect(() => {
    if (!autoplay) return;
    const id = setInterval(() => setPlay((n) => n + 1), 1800);
    return () => clearInterval(id);
  }, [autoplay]);
  return (
    <Section title="InkSettle" note="a finished line settles from muted to ink, start to end, once (400 ms)">
      <Card>
        <InkSettle key={play} text="Searched flights on tap.pt" play={play > 0} />
        <InkSettle text="Compared fares on 4 sites" play={false} />
      </Card>
      <Button variant="secondary" label="Settle" onPress={() => setPlay((n) => n + 1)} />
    </Section>
  );
}

/** Each step crosses a digit boundary at least once, both ways (9 → 0 rolls forward; 0 → 9 rolls back). */
const SPARKS = ["244.8M", "243.9M", "244.1M", "242.0M", "239.7M", "240.3M"];

function Rolling({ autoplay }: { autoplay: boolean }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!autoplay) return;
    const id = setInterval(() => setI((n) => (n + 1) % SPARKS.length), 1600);
    return () => clearInterval(id);
  }, [autoplay]);
  const pct = 2 + i * 3;
  return (
    <Section title="RollingNumber" note="per-digit columns · only changed digits roll · ones first · tabular · grows with Dynamic Type">
      <Card>
        <RollingNumber value={SPARKS[i]} variant="numeric.display" />
        <Row style={styles.rollRow}>
          <RollingNumber value={`${pct}%`} variant="subheadline" color="secondary" />
          <Text variant="subheadline" color="secondary">
            used
          </Text>
        </Row>
      </Card>
      <Row>
        <Button block={false} variant="secondary" label="Next" onPress={() => setI((n) => (n + 1) % SPARKS.length)} />
        <Button block={false} variant="secondary" label="Back" onPress={() => setI((n) => (n + SPARKS.length - 1) % SPARKS.length)} />
      </Row>
    </Section>
  );
}

const PULSES: PodPulseState[] = ["awake", "working", "sealing", "sealed", "unsealing", "offline", "unreachable"];

function Pulses() {
  return (
    <Section title="PodPulse" note="the pod's state as a 5 × 5 glyph · 15 pt beside words, 44 pt on the Pod page · still under Reduce Motion">
      <Card>
        <Row style={styles.marks}>
          {PULSES.map((s) => (
            <View key={s} style={styles.markCell}>
              <PodPulse state={s} size={44} />
              <PodPulse state={s} />
              <Caption>{s}</Caption>
            </View>
          ))}
        </Row>
      </Card>
    </Section>
  );
}

const REPLY =
  "I found three tables for Friday.\n\n**Casa Lume** has a booth at 8 PM for four, and it’s 10 minutes from you.\n\n- Tapas Bar Toro: 7:30 PM, patio\n- Nori House: 8:15 PM, counter only\n\nWant me to hold Casa Lume?";

function Streaming({ autoplay }: { autoplay: boolean }) {
  const { colors } = useTheme();
  // autoplay starts empty; "Stream again" empties it from its press (no state set inside the effect)
  const [n, setN] = useState(autoplay ? 0 : REPLY.length);
  const [at, setAt] = useState(0);
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (!autoplay && run === 0) return;
    // whole words, as model tokens arrive, a chunk every 90 ms
    const words = REPLY.split(/(?<=\s)/);
    let k = 0;
    let len = 0;
    const id = setInterval(() => {
      if (k >= words.length) return clearInterval(id);
      const take = 1 + (k % 3);
      for (let j = 0; j < take && k < words.length; j++) len += words[k++].length;
      setN(len);
      setAt(Date.now());
    }, 90);
    return () => clearInterval(id);
  }, [autoplay, run]);
  return (
    <Section title="StreamingText" note="one renderer while streaming and after · each chunk fades in over 180 ms · catch-up past 350 ms">
      <Card>
        <StreamingText text={REPLY.slice(0, n)} streaming={n < REPLY.length} updatedAt={at} veil={colors.bg.surface} />
      </Card>
      <Button
        variant="secondary"
        label="Stream again"
        onPress={() => {
          setN(0);
          setRun((r) => r + 1);
        }}
      />
    </Section>
  );
}

function Shield() {
  const { width } = useWindowDimensions();
  const w = Math.min(width, layout.chatColumn) - 32 - 32;
  const p = useSharedValue(0.62);
  return (
    <Section title="ShieldTrace" note="the outline around the amount draws with the slide (one number) · here held at 62%">
      <Card>
        <ShieldTrace width={w} height={94} progress={p}>
          <Text variant="numeric.display" maxFontSizeMultiplier={1.2} style={styles.amount}>
            $412.80
          </Text>
          <Text variant="footnote" color="secondary" maxFontSizeMultiplier={1.2}>
            Delta DL 2041
          </Text>
        </ShieldTrace>
      </Card>
    </Section>
  );
}

/** A card taller than 8,192 px at 3× (2,731 pt): before, the comet was dropped here. */
function BeamTall() {
  const { colors, elevation } = useTheme();
  return (
    <Section title="Beam · a tall card" note="3,000 pt tall: the comet keeps lapping (the canvas renders at a lower density past the texture limit)">
      <Beam variant="comet" radius={radius.panel}>
        <View style={[styles.tall, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
          {Array.from({ length: 12 }, (_, k) => (
            <Text key={k} variant="body.long" color={k % 2 ? "secondary" : "primary"}>
              {k * 250} pt · the comet laps 3.6 s along the perimeter of this card, at constant speed, and never whips at the corners.
            </Text>
          ))}
        </View>
      </Beam>
    </Section>
  );
}

const styles = StyleSheet.create({
  tables: { gap: 28 },
  stack: { gap: 12 },
  pair: { flexDirection: "row", gap: 10 },
  pairItem: { flex: 1 },
  flex: { flex: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  glassStage: { height: 120, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden", justifyContent: "center" },
  iconRow: { justifyContent: "center", gap: 16 },
  underText: { position: "absolute", start: 16, end: 16, top: 22 },
  codeCell: { gap: 8 },
  amount: { marginTop: 14 },
  discRow: { gap: 16, alignItems: "flex-end" },
  discCell: { alignItems: "center", gap: 6 },
  thumb: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  swipeRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 4 },
  marks: { justifyContent: "space-between", gap: 8 },
  markCell: { alignItems: "center", gap: 6, minWidth: 44 },
  rollRow: { gap: 4, alignItems: "flex-start" },
  tall: { minHeight: 3000, borderRadius: radius.panel, borderCurve: "continuous", padding: 20, gap: 220 },
});
