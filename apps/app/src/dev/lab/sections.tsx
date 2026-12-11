/**
 * Lab sections: a gallery of every primitive (dev only). Each takes `autoplay` so motion can be
 * verified headlessly (record.sh contact sheets).
 */

import { LinearGradient } from "expo-linear-gradient";
import { type Href, router } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { angleToPoints, concentric, elevation, colors as palette, radius, space, syloLight, type TypeToken, typeScale, useTheme } from "@/design";
import { HELPERS_ROUTES } from "@/features/background/devRoutes";
import { CARD_LAB } from "@/features/chat/dev";
import { LIBRARY_ROUTES } from "@/features/library/devRoutes";
import { MEPEDIA_ROUTES } from "@/features/mepedia/devRoutes";
import { CONNECT_ROUTES, EGG_ROUTES, SIGNED_IN_LOOK_ROUTES, WHERE_ROUTES } from "@/features/onboarding/devRoutes";
import { KEYS_LIVE_ROUTES } from "@/features/onboarding/keys/sample";
import { SETTINGS_ROUTES } from "@/features/settings/devRoutes";
import { SYLO_ROUTES } from "@/features/sylo/devRoutes";
import { THINGS_ROUTES } from "@/features/things/devRoutes";
import { TODAY_ROUTES } from "@/features/today/devRoutes";
import { Beam, LogoMark, RevealText, ShimmerText, Sky } from "@/fx";
import { type Mood, type RingKind, SyloPresence } from "@/presence";
import { BrandHeading, Button, Clay, type ClayName, clayAssets, Field, Glass, PressableScale, Text } from "@/ui";
import { Caption, Card, Row, Section } from "./LabKit";
import { ControlsGallery, MotionGallery, Pick } from "./PrimitivesLab";

// ───────────────────────────────────────── index
export const ROUTES: { href: string; label: string }[] = [
  { href: "/arrival", label: "Arrival" },
  { href: "/arrival?state=end", label: "Arrival · end state" },
  { href: "/arrival?state=returning", label: "Arrival · returning" },
  { href: "/arrival?state=reduced", label: "Arrival · Reduce Motion" },
  { href: "/arrival?autoplay=1", label: "Whole flow · autoplay (Arrival to first message)" },
  { href: "/phone", label: "Phone" },
  { href: "/phone?state=empty", label: "Phone · empty" },
  { href: "/phone?state=filled", label: "Phone · filled" },
  { href: "/phone?state=invalid", label: "Phone · invalid" },
  { href: "/phone?state=busy", label: "Phone · busy" },
  { href: "/phone?state=picker", label: "Phone · country sheet" },
  { href: "/phone?state=typing", label: "Phone · typing (number in, keyboard up)" },
  { href: "/phone?autoplay=1", label: "Phone · autoplay (types, continues)" },
  { href: "/phone-code", label: "Code" },
  { href: "/phone-code?state=filled", label: "Code · 3 of 6" },
  { href: "/phone-code?state=wrong", label: "Code · wrong" },
  { href: "/phone-code?state=right", label: "Code · right" },
  { href: "/phone-code?state=resend", label: "Code · resend ready" },
  { href: "/phone-code?state=locked", label: "Code · too many tries" },
  { href: "/phone-code?autoplay=right", label: "Code · autoplay right (typed)" },
  { href: "/phone-code?autoplay=wrong", label: "Code · autoplay wrong" },
  { href: "/phone-code?autoplay=paste", label: "Code · autoplay autofill" },
  { href: "/keys", label: "Keys · explainer" },
  { href: "/keys?state=forge", label: "Keys · forge (hold)" },
  { href: "/keys?state=forge&variant=tap", label: "Keys · forge (tap)" },
  { href: "/keys?state=still", label: "Keys · still forging" },
  { href: "/keys?state=done", label: "Keys · made (receipt)" },
  { href: "/keys?autoplay=hold", label: "Keys · autoplay hold" },
  { href: "/keys?autoplay=tap&slow=1", label: "Keys · autoplay tap, slow forge" },
  { href: "/kit?state=sealed", label: "Emergency Kit · sealed" },
  { href: "/kit?state=open", label: "Emergency Kit · open (fogged)" },
  { href: "/kit?autoplay=peel", label: "Emergency Kit · autoplay peel" },
  { href: "/kit?autoplay=wipe", label: "Emergency Kit · autoplay wipe + refog" },
  { href: "/kit?autoplay=pdf", label: "Emergency Kit · Save as PDF toast" },
  ...SIGNED_IN_LOOK_ROUTES,
  ...KEYS_LIVE_ROUTES,
  { href: "/name", label: "Make it yours (yours when it isn't known, then its name and look on one page)" },
  { href: "/name?state=empty", label: "Name and look · empty (Sylo placeholder, Call me Sylo)" },
  { href: "/name?state=typing", label: "Name and look · typing (keyboard focus mode, the look row in view)" },
  { href: "/name?state=long", label: "Name and look · long name (Continue)" },
  { href: "/name?state=emoji", label: "Name and look · emoji" },
  { href: "/name?state=jobtitle", label: "Name and look · job title nudge" },
  { href: "/name?state=you", label: "Your name · Juno asks what to call you (empty)" },
  { href: "/name?state=you-typing", label: "Your name · typing (keyboard focus mode)" },
  { href: "/name?state=you-long", label: "Your name · a long name (still pod)" },
  { href: "/name?state=you&rm=1", label: "Your name · Reduce Motion (the wave a still)" },
  { href: "/name?state=empty&rm=1", label: "Name and look · Reduce Motion (the wave a still)" },
  { href: "/name?autoplay=1", label: "Make it yours · autoplay (types Hamed, says hello, types Juno, Call me Juno)" },
  ...WHERE_ROUTES,
  ...EGG_ROUTES,
  { href: "/autonomy?state=never", label: "Autonomy · your Sylo on the dial, Proactive picked (a level never set)" },
  { href: "/autonomy?state=never&rm=1", label: "Autonomy · Reduce Motion (the creature placed)" },
  { href: "/autonomy?state=loading", label: "Autonomy · the level on its way, then it comes" },
  { href: "/autonomy?state=silent", label: "Autonomy · the level never comes: Continue says so, Try again or Not now" },
  { href: "/autonomy?state=offline", label: "Autonomy · not connected: Continue says so" },
  { href: "/autonomy?state=unavailable", label: "Autonomy · your Sylo can't read its level: set it anew" },
  { href: "/autonomy?state=slow", label: "Autonomy · your Sylo slow to answer (Setting…)" },
  { href: "/autonomy?state=busy", label: "Autonomy · turned down for now: Try again or Not now" },
  { href: "/autonomy?state=refused", label: "Autonomy · turned down" },
  { href: "/autonomy?state=held", label: "Autonomy · a level held already: straight on to Chat" },
  { href: "/autonomy?state=older", label: "Autonomy · an older Sylo, with no level: straight on to Chat" },
  { href: "/chat", label: "Chat" },
  { href: "/chat?state=empty", label: "Chat · empty" },
  { href: "/chat?state=first", label: "Chat · first message" },
  { href: "/chat?autoplay=flight", label: "Chat · flight (autoplay)" },
  { href: "/chat?state=ledger-running", label: "Chat · ledger running" },
  { href: "/chat?state=ledger-fold", label: "Chat · ledger folding (live)" },
  { href: "/chat?state=reactions", label: "Chat · reactions" },
  { href: "/chat?state=react-bar", label: "Chat · reactions: the bar" },
  { href: "/chat?state=react-back", label: "Chat · reactions: Sylo’s lands, changes, goes" },
  { href: "/chat?state=react-cases", label: "Chat · reactions: a chip on each kind of bubble" },
  { href: "/chat?state=ledger-done", label: "Chat · ledger receipt" },
  { href: "/chat?state=long", label: "Chat · long reply" },
  { href: "/chat?state=cards", label: "Cards · strip, pick lit" },
  { href: "/chat?autoplay=deal", label: "Cards · the deal (live)" },
  { href: "/chat?state=picked", label: "Cards · you chose" },
  { href: "/chat?state=approval", label: "Approval · pending" },
  { href: "/chat?autoplay=slide", label: "Approval · slide, Face ID, receipt" },
  { href: "/chat?autoplay=slide-fail", label: "Approval · slide, check fails" },
  { href: "/chat?autoplay=slide-short", label: "Approval · let go early" },
  { href: "/chat?autoplay=decline", label: "Approval · Not now" },
  { href: "/chat?state=booked", label: "Approval · booked receipt" },
  { href: "/chat?state=declined", label: "Approval · declined receipt" },
  { href: "/chat?state=composing", label: "Chat in its tab · composing (keyboard over the bar)" },
  { href: "/today", label: "Today · accessory idle (nothing drawn)" },
  { href: "/today?y=end", label: "Today · scrolled under the glass" },
  { href: "/today?accessory=working", label: "Accessory · Working" },
  { href: "/today?accessory=needs", label: "Accessory · Needs you" },
  { href: "/today?accessory=news", label: "Accessory · News" },
  { href: "/today?accessory=undo&ms=6000", label: "Accessory · Undo (6 s window)" },
  { href: "/today?accessory=sealed", label: "Accessory · sealed" },
  { href: "/today?accessory=offline", label: "Accessory · offline" },
  { href: "/today?autoplay=errand", label: "Accessory · a live errand from Today (Working → News, Chat dot)" },
  { href: "/chat?badge=3", label: "Chat badge · 3 waiting" },
  { href: "/today?minimize=1&y=end", label: "Spike · minimise on scroll (inline accessory)" },
  ...TODAY_ROUTES,
  ...SETTINGS_ROUTES,
  ...SYLO_ROUTES,
  ...CARD_LAB,
  ...THINGS_ROUTES,
  ...HELPERS_ROUTES,
  ...MEPEDIA_ROUTES,
  ...CONNECT_ROUTES,
  ...LIBRARY_ROUTES,
];

export const LAB_SECTIONS = [
  "index",
  "tokens",
  "type",
  "ui",
  "fx",
  "presence",
  "avatars",
  "filmed",
  "bots",
  "nav",
  "icons",
  "flights",
  "stickers",
  "genui",
  "matters",
] as const;
export type LabSection = (typeof LAB_SECTIONS)[number];

export function IndexSection() {
  return (
    <>
      <Section
        title="Routes"
        note="Every built screen lists its ?state= values here. Every onboarding step is built. ?autoplay=1 on Arrival walks the whole flow to the first message."
      >
        <View style={styles.list}>
          {ROUTES.map((r) => (
            <LinkRow key={r.href} label={r.label} href={r.href} />
          ))}
        </View>
      </Section>
      <Section
        title="Lab"
        note="?section= tokens · type · ui · fx · presence · nav · icons · stickers. Flags: ?rm=1 (Reduce Motion), ?rt=1 (Reduce Transparency), ?autoplay=1, ?y=<scroll>, ?only=<block> (one block, no head), ?tour=1|<ms> (scrolls a screen at a time), ?look=rt|clear (the persisted Reduce Transparency, for real screens)."
      >
        <View style={styles.list}>
          {LAB_SECTIONS.filter((s) => s !== "index").map((s) => (
            <LinkRow key={s} label={s} href={`/lab?section=${s}`} />
          ))}
          <LinkRow label="presence · hero 200, working, live" href="/lab?section=presence&mood=working&size=200" />
          <LinkRow label="presence · autoplay moods" href="/lab?section=presence&autoplay=1" />
          <LinkRow label="fx · autoplay" href="/lab?section=fx&autoplay=1" />
          <LinkRow label="ui · the code field, typed, wrong, pasted, right (loops)" href="/lab?section=ui&only=code&autoplay=1" />
          <LinkRow label="ui · the slide: approved, failed, short (loops)" href="/lab?section=ui&only=slide&autoplay=1" />
          <LinkRow label="ui · icon buttons under Reduce Transparency" href="/lab?section=ui&only=icon-buttons&rt=1" />
          <LinkRow label="fx · numbers rolling across tens (loops)" href="/lab?section=fx&only=rolling&autoplay=1" />
          <LinkRow label="fx · a 3,000 pt card keeps its comet" href="/lab?section=fx&only=beam-tall" />
        </View>
      </Section>
    </>
  );
}

function LinkRow({ label, href }: { label: string; href: string }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={() => router.push(href as Href)}
      accessibilityLabel={label}
      style={[styles.linkRow, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
    >
      <Text variant="body">{label}</Text>
      <Text variant="footnote" color="tertiary">
        {href}
      </Text>
    </PressableScale>
  );
}

// ───────────────────────────────────────── tokens
export function TokensSection() {
  const theme = useTheme();
  const c = theme.colors;
  const swatches: [string, string][] = [
    ["bg.canvas", c.bg.canvas],
    ["bg.surface", c.bg.surface],
    ["bg.surfaceRaised", c.bg.surfaceRaised],
    ["bg.sunken", c.bg.sunken],
    ["bg.muted", c.bg.muted],
    ["bg.inverse", c.bg.inverse],
    ["text.primary", c.text.primary],
    ["text.secondary", c.text.secondary],
    ["text.tertiary", c.text.tertiary],
    ["text.eyebrow", c.text.eyebrow],
    ["text.link", c.text.link],
    ["accent.solid", c.accent.solid],
    ["bubble.me", c.bubble.meBg],
    ["bubble.them", c.bubble.themBg],
    ["success", c.status.successSolid],
    ["warning", c.status.warningSolid],
    ["danger", c.status.dangerSolid],
    ["pod.interior", c.pod.interior],
  ];
  const grads: [string, { colors: readonly string[]; locations: readonly number[] }, number][] = [
    ["signature", theme.light.signature, 90],
    ["deepCta.label", syloLight.deepCta.label, 100],
    ["deepCta.display", syloLight.deepCta.display, 100],
    ["ring (loop)", theme.light.ring, 90],
    ["soft", theme.light.soft, 135],
  ];
  return (
    <>
      <Section title="Semantic colour" note={`${theme.scheme} · roles only, never primitives`}>
        <View style={styles.swatches}>
          {swatches.map(([name, value]) => (
            <View key={name} style={styles.swatch}>
              <View style={[styles.chip, { backgroundColor: value, borderColor: c.border.subtle }]} />
              <Text variant="caption2" color="secondary" numberOfLines={1}>
                {name}
              </Text>
            </View>
          ))}
        </View>
      </Section>
      <Section title="Sylo Light" note="Stops precomputed in oklab (8–13 per gradient)">
        {grads.map(([name, g, angle]) => {
          const pts = angleToPoints(angle);
          return (
            <View key={name} style={{ gap: 6 }}>
              <LinearGradient
                colors={g.colors as unknown as [string, string, ...string[]]}
                locations={g.locations as unknown as [number, number, ...number[]]}
                start={pts.start}
                end={pts.end}
                style={styles.gradient}
              />
              <Text variant="caption" color="tertiary">
                {name} · {g.colors.length} stops
              </Text>
            </View>
          );
        })}
      </Section>
      <Section title="Elevation" note="card · lift · pill · field · fieldFocus · cta (RN boxShadow strings)">
        <Row style={{ gap: 16 }}>
          {(["card", "lift", "pill", "field", "fieldFocus", "cta"] as const).map((k) => (
            <View key={k} style={{ alignItems: "center", gap: 8 }}>
              <View style={[styles.elev, { backgroundColor: c.bg.surface, boxShadow: elevation[k][theme.scheme] }]} />
              <Caption>{k}</Caption>
            </View>
          ))}
        </Row>
      </Section>
      <Section title="Radii" note="tag 6 · tile 10 · row 14 · bubble 20 · card 24 · panel 28 · hero 32 · full">
        <Row>
          {(["tag", "tile", "row", "bubble", "card", "panel", "hero"] as const).map((k) => (
            <View key={k} style={{ alignItems: "center", gap: 6 }}>
              <View style={[styles.radius, { borderRadius: radius[k], backgroundColor: c.bg.sunken, borderColor: c.border.default }]} />
              <Caption>{k}</Caption>
            </View>
          ))}
        </Row>
      </Section>
      <Section title="Spacing" note="4 pt base, 2 pt optical steps">
        <View style={{ gap: 4 }}>
          {Object.values(space).map((v) => (
            <View key={v} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: v * 2.5, height: 8, borderRadius: 4, backgroundColor: c.accent.solid }} />
              <Text variant="caption" color="tertiary">
                {v}
              </Text>
            </View>
          ))}
        </View>
      </Section>
      <Text variant="caption2" color="tertiary" style={{ paddingTop: 16 }}>
        {Object.keys(palette.light).length} semantic groups per theme
      </Text>
    </>
  );
}

// ───────────────────────────────────────── type
export function TypeSection() {
  const tokens = Object.keys(typeScale) as TypeToken[];
  return (
    <Section title="Type scale" note="iOS system font; tracking only at ≥ 20 pt (eyebrow excepted)">
      <View style={{ gap: 14 }}>
        {tokens.map((t) => (
          <View key={t} style={{ gap: 2 }}>
            <Text variant="caption2" color="tertiary">
              {t} · {typeScale[t].fontSize}/{typeScale[t].lineHeight} · {typeScale[t].fontWeight}
            </Text>
            <Text variant={t} numberOfLines={1}>
              {t.startsWith("numeric") ? "$620.00" : t.startsWith("mono") ? "orbit maple velvet 0x9f3a" : "Your AI, not theirs."}
            </Text>
          </View>
        ))}
      </View>
    </Section>
  );
}

// ───────────────────────────────────────── ui
export function UISection({ only, autoplay = false }: { only?: string; autoplay?: boolean }) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Pick id="button" only={only}>
        <Section title="Button" note="ink acts · deep commits (once per flow) · secondary · ghost">
          <View style={{ gap: 12 }}>
            <Button label="Continue" />
            <Button variant="deep" size="hero" label="Get started" shimmer shimmerDelay={400} />
            <Button variant="secondary" label="Use password" />
            <Button variant="ghost" label="Not now" />
            <Button label="Make my keys" loading={busy} onPress={() => setBusy((b) => !b)} />
            <Row>
              <Button block={false} label="Hug" />
              <Button block={false} variant="secondary" label="Disabled" disabled />
            </Row>
          </View>
        </Section>
      </Pick>
      <Pick id="brand" only={only}>
        <Section title="BrandHeading" note="eyebrow → display → tertiary lede">
          <BrandHeading eyebrow="Your keys" title="Made on this iPhone." lede="Only you hold these. Encrypted in storage." />
        </Section>
      </Pick>
      <Pick id="field" only={only}>
        <Section title="Field" note="rest · focus ring (crossfaded layer) · error">
          <Field label="Phone number" placeholder="(555) 010-0199" helper="Only used to stop spam accounts." keyboardType="phone-pad" />
          <Field label="Name" defaultValue="Sylo" forceFocus />
          <Field label="Code" defaultValue="12345" error="That code didn’t match. Check the latest text and try again." />
          {/* in a card: the corner nests in the panel's (concentric(panel, 20) = 8) */}
          <View style={[styles.fieldCard, { backgroundColor: theme.colors.bg.surface, boxShadow: theme.elevation.card }]}>
            <Field label="Security code" placeholder="123" keyboardType="number-pad" corner={concentric("panel", 20)} forceFocus />
          </View>
        </Section>
      </Pick>
      <Pick id="glass" only={only}>
        <Section title="Glass" note="functional chrome only; solid under Reduce Transparency">
          <View style={styles.glassStage}>
            <Sky intensity="panel" />
            <Glass interactive style={styles.glassPill}>
              <Text variant="subheadline.strong">Working on it…</Text>
            </Glass>
          </View>
        </Section>
      </Pick>
      <Pick id="clay" only={only}>
        <Section title="Clay" note="clayPop on mount (plush); 2x masters, sharp to px/2 pt">
          <View style={styles.clayGrid}>
            {(Object.keys(clayAssets) as ClayName[]).map((n, i) => (
              <View key={n} style={{ alignItems: "center", width: 72, gap: 4 }}>
                <Clay name={n} size={48} pop delay={i * 25} />
                <Text variant="caption2" color="tertiary" numberOfLines={1}>
                  {n}
                </Text>
              </View>
            ))}
          </View>
        </Section>
      </Pick>
      <Pick id="press" only={only}>
        <Section title="PressableScale" note=".97 / 110 ms out · release on snap">
          <PressableScale pressScale="pressLarge" style={[styles.pressCard, { backgroundColor: theme.colors.bg.surface, boxShadow: theme.elevation.card }]}>
            <Text variant="headline">Press me</Text>
            <Text variant="subheadline" color="secondary">
              Large cards take .98
            </Text>
          </PressableScale>
        </Section>
      </Pick>
      <ControlsGallery only={only} autoplay={autoplay} />
    </>
  );
}

// ───────────────────────────────────────── fx
export function FXSection({ autoplay, only }: { autoplay: boolean; only?: string }) {
  const theme = useTheme();
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(0);
  const [status, setStatus] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => setOpen(1), 400);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!autoplay) return;
    const id = setInterval(() => {
      setTick((n) => n + 1);
      setOpen((o) => (o ? 0 : 1));
      setStatus((s) => (s + 1) % LINES.length);
    }, 2600);
    return () => clearInterval(id);
  }, [autoplay]);

  return (
    <>
      <Pick id="sky" only={only}>
        <Section title="Sky" note="SkSL ½ res, 30 fps clock, grain inside; hero · section(fade .4) · panel">
          <View style={styles.skyRow}>
            {(["hero", "section", "panel"] as const).map((k) => (
              <View key={k} style={[styles.skyTile, { borderColor: theme.colors.border.subtle, backgroundColor: theme.colors.bg.canvas }]}>
                <Sky intensity={k} fade={k === "section" ? 0.4 : 1} />
                <Caption>{k}</Caption>
              </View>
            ))}
          </View>
        </Section>
      </Pick>
      <Pick id="logo" only={only}>
        <Section title="LogoMark" note="the pod opens: top lifts 4, lower facets part 2, light spills">
          <Row style={{ justifyContent: "space-around" }}>
            <View style={{ alignItems: "center", gap: 8 }}>
              <LogoMark size={88} />
              <Caption>static</Caption>
            </View>
            <View style={{ alignItems: "center", gap: 8 }}>
              <LogoMark size={88} open={open} />
              <Caption>open={open}</Caption>
            </View>
          </Row>
          <Button variant="secondary" label={open ? "Close" : "Open"} onPress={() => setOpen((o) => (o ? 0 : 1))} />
        </Section>
      </Pick>
      <Pick id="reveal" only={only}>
        <Section title="RevealText" note="one display line, ≤ 400 ms, per word or glyph">
          <Card>
            <RevealText key={`w${tick}`} text="Hi, I’m your Sylo." variant="display" />
            <RevealText key={`g${tick}`} text="Sylo" by="glyph" variant="display.xl" delay={200} />
          </Card>
          <Button variant="secondary" label="Replay" onPress={() => setTick((n) => n + 1)} />
        </Section>
      </Pick>
      <Pick id="shimmer" only={only}>
        <Section title="ShimmerText" note="darker band, 140 pt/s, passes 1 · .6 · .35">
          <Card>
            <ShimmerText text={LINES[status]} />
            <ShimmerText text="Comparing fares on 4 sites…" variant="body" color="secondary" />
          </Card>
        </Section>
      </Pick>
      <Pick id="beam" only={only}>
        <Section title="Beam" note="comet laps 3.6 s along the perimeter · ring rotates">
          <Beam variant="comet" radius={radius.panel}>
            <View style={[styles.beamCard, { backgroundColor: theme.colors.bg.surface, boxShadow: theme.elevation.card }]}>
              <Text variant="headline">Sylo wants to book a flight</Text>
              <Text variant="subheadline" color="secondary">
                Flight · TAP 1331 · Oct 12
              </Text>
            </View>
          </Beam>
          <Beam variant="ring" radius={radius.full} stroke={2}>
            <View style={[styles.beamPill, { backgroundColor: theme.colors.bg.sunken }]}>
              <Text variant="body" color="tertiary">
                Ask Sylo…
              </Text>
            </View>
          </Beam>
          <Beam variant="comet" radius={radius.card} moving={false}>
            <View style={[styles.beamCard, { backgroundColor: theme.colors.bg.surface, boxShadow: theme.elevation.card }]}>
              <Text variant="subheadline" color="secondary">
                Static (arbiter gave the slot elsewhere)
              </Text>
            </View>
          </Beam>
        </Section>
      </Pick>
      <MotionGallery only={only} autoplay={autoplay} />
    </>
  );
}

const LINES = ["Reading opentable.com…", "Checking your calendar…", "Comparing 3 tables for Friday…"];

// ───────────────────────────────────────── presence
export const MOODS: Mood[] = ["idle", "listening", "working", "needsYou", "guard", "pleased", "sealed", "offline"];

export function PresenceSection({ autoplay, mood: initialMood, size, live }: { autoplay: boolean; mood?: Mood; size: number; live: boolean }) {
  const [mood, setMood] = useState<Mood>(initialMood ?? "idle");
  const [wave, setWave] = useState(0);
  useEffect(() => {
    if (!autoplay) return;
    let i = MOODS.indexOf(mood);
    const id = setInterval(() => {
      i = (i + 1) % MOODS.length;
      setMood(MOODS[i]);
    }, 2400);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplay]);

  return (
    <>
      <Section title={`Hero · ${mood}`} note="live clip over the still; 200 ms crossfades; character ≤ 128 pt">
        <View style={styles.hero}>
          <SyloPresence key={`hero${wave}`} size={size} mood={mood} gesture={wave ? "wave" : null} />
        </View>
        <Row style={{ justifyContent: "center" }}>
          {MOODS.map((m) => (
            <PressableScale key={m} onPress={() => setMood(m)} accessibilityLabel={m} style={styles.moodChip}>
              <Text variant="caption.strong" color={m === mood ? "accent" : "secondary"}>
                {m}
              </Text>
            </PressableScale>
          ))}
        </Row>
        <Button variant="secondary" label="Wave" onPress={() => setWave((n) => n + 1)} />
      </Section>
      <Section title="Every mood · 120 and 56" note={live ? "live clips" : "stills (add ?live=1 for clips)"}>
        <View style={styles.moodGrid}>
          {MOODS.map((m) => (
            <View key={m} style={styles.moodCell}>
              <SyloPresence size={120} mood={m} live={live} />
              <SyloPresence size={56} mood={m} live={false} />
              <Caption>{m}</Caption>
            </View>
          ))}
        </View>
      </Section>
      <Section title="Rings" note="none · idle · working · needsYou · sealed · offline">
        <Row style={{ flexWrap: "nowrap", gap: 4 }}>
          {(["none", "idle", "working", "needsYou", "sealed", "offline"] as RingKind[]).map((r) => (
            <View key={r} style={{ alignItems: "center", gap: 6, flex: 1 }}>
              <SyloPresence size={50} mood="idle" ring={r} live={false} glow={r !== "none" && r !== "offline" && r !== "sealed"} />
              <Caption>{r}</Caption>
            </View>
          ))}
        </Row>
      </Section>
    </>
  );
}

const styles = StyleSheet.create({
  list: { gap: 8 },
  linkRow: { borderRadius: radius.row, borderCurve: "continuous", borderWidth: 1, paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
  swatches: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  swatch: { width: 78, gap: 4 },
  chip: { height: 44, borderRadius: radius.tile, borderCurve: "continuous", borderWidth: 1 },
  gradient: { height: 36, borderRadius: radius.tile, borderCurve: "continuous" },
  elev: { width: 72, height: 48, borderRadius: radius.row, borderCurve: "continuous" },
  radius: { width: 56, height: 56, borderWidth: 1, borderCurve: "continuous" },
  glassStage: { height: 120, borderRadius: radius.card, overflow: "hidden", alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  glassPill: { borderRadius: radius.full, paddingHorizontal: 20, height: 44, justifyContent: "center" },
  clayGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "space-between" },
  pressCard: { borderRadius: radius.card, borderCurve: "continuous", padding: 20, gap: 4 },
  fieldCard: { borderRadius: radius.panel, borderCurve: "continuous", padding: 20 },
  skyRow: { flexDirection: "row", gap: 10 },
  skyTile: {
    flex: 1,
    height: 180,
    borderRadius: radius.card,
    borderCurve: "continuous",
    overflow: "hidden",
    borderWidth: 1,
    justifyContent: "flex-end",
    paddingBottom: 8,
  },
  beamCard: { borderRadius: radius.panel, borderCurve: "continuous", padding: 18, gap: 4 },
  beamPill: { borderRadius: radius.full, height: 48, justifyContent: "center", paddingHorizontal: 18 },
  hero: { alignItems: "center", paddingVertical: 24 },
  moodChip: { paddingHorizontal: 10, paddingVertical: 12, minHeight: 44, justifyContent: "center" },
  moodGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 20 },
  moodCell: { width: "48%", alignItems: "center", gap: 10 },
});
