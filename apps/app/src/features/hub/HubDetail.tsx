/**
 * An item's page in the Hub, drawn as the App Store draws a product page: its picture, name and line over its buttons; what it does; Try asking (an app's
 * screens, a soul's sample chat); Safety, with everything it can reach and never does shown at once; What's inside, in a sentence or two and a link to the
 * source; Information; and, last, the card that says Sylo audited it. One page for an app, a skill and a soul, each kind saying its own words. A phone is one
 * column of cards; a wide window is the same parts in the App Store's order, in one column.
 *
 * Once an app is added, a skill saved or a soul in use, the buttons are Remove, in the place of Add, and the one thing that goes with it: View usage for an app
 * that runs from the Hub, Manage for one built into Sylo, Try for a skill.
 */
import { MAX_SAVED_SKILLS } from "@sylo/protocol/client/apps";
import { appWords } from "@sylo/protocol/client/work-source";
import { router } from "expo-router";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { haptic, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, IconButton } from "@/ui";
import { appUsageHref } from "./app-usage-route";
import type { HubEntry, SkillEntry } from "./catalogue";
import { Block } from "./detail-parts";
import { AskCards, InfoGroup, InsideCard, Screens, SoulExchanges } from "./detail-sections";
import { gutterFor, toChat, useWide } from "./frame";
import { ShareIcon } from "./icons";
import { Later } from "./later";
import { T } from "./look";
import { Audit, Picture } from "./parts";
import { PreviewTag } from "./preview-tag";
import { paragraphsOf, safetyOf } from "./safety";
import { SafetyCard } from "./safety-card";
import { shareEntry } from "./share";
import { standingNote, standingTone } from "./standing";
import { Description, InfoGrid, Section, Tile } from "./store";
import { type HubActions, said, tell } from "./use-actions";
import { HUB_LINES, saysText, whyNotLine } from "./words";

/** Where each kind says what it is, under its name ("Skill · Created by Sylo"). */
const kindWord = (entry: HubEntry): string => (entry.kind === "app" ? HUB_LINES.stripApp : entry.kind === "soul" ? HUB_LINES.stripSoul : HUB_LINES.stripSkill);

/** The page of one item of the Hub, whatever its kind, drawn from what it is handed (the person's apps, saved skills and soul are read once, above), so each state of it can be shown as it is. */
export function HubDetail({ entry, actions }: { entry: HubEntry; actions: HubActions }) {
  useLanguageUpdates();
  const wide = useWide();
  const kept = actions.has(entry);
  const pad = wide ? 0 : 16;
  const top = wide ? 0 : 24;
  const full = entry.kind === "skill" && !kept && actions.keeps.saved.length >= MAX_SAVED_SKILLS;
  const note =
    actions.why !== undefined && entry.kind === "app" && !kept
      ? actions.why
      : entry.kind === "soul" && actions.soul.why !== undefined && !kept
        ? whyNotLine(actions.soul.why)
        : full
          ? HUB_LINES.savedFull
          : undefined;
  const safe = useMemo(() => safetyOf(entry), [entry]);

  const lead = <Lead entry={entry} actions={actions} />;
  const noteLine =
    note === undefined ? null : (
      <View style={[styles.note, { paddingHorizontal: gutterFor(wide) }]}>
        <T kind="foot" tone="tertiary" testID={full ? "hub-saved-full" : "hub-why-not"}>
          {note}
        </T>
      </View>
    );
  const older = entry.kind === "soul" && actions.soul.isOlder(entry) ? <Older actions={actions} /> : null;

  if (!wide) {
    // a phone: one column of cards, in the order of the page
    const does = (
      <Block title={HUB_LINES.whatItDoes} pad={pad} top={top} testID="hub-does">
        <View style={{ gap: 10 }}>
          {paragraphsOf(entry.description).map((paragraph) => (
            <T key={paragraph} kind="bodyLong">
              {paragraph}
            </T>
          ))}
        </View>
      </Block>
    );
    const safety = (
      <Block title={HUB_LINES.safetyTitle} pad={pad} top={top} bare>
        <SafetyCard safe={safe} />
      </Block>
    );
    const inside = (
      <Block title={HUB_LINES.insideTitle} pad={pad}>
        <InsideCard entry={entry} hashes={safe.hashes} />
      </Block>
    );
    const info = (
      <View style={[styles.info, { paddingHorizontal: pad }]} testID="hub-info">
        <T kind="heading" accessibilityRole="header" style={styles.infoTitle}>
          {HUB_LINES.infoTitle}
        </T>
        <InfoGroup entry={entry} />
      </View>
    );
    return (
      <>
        {lead}
        {noteLine}
        {older}
        {does}
        <Later>
          <Preview entry={entry} wide={false} pad={pad} />
          {safety}
          {inside}
          {info}
          <View style={{ paddingHorizontal: pad }}>
            <Audit entry={entry} flush />
          </View>
        </Later>
      </>
    );
  }

  // ── a wide window: the App Store's own order, in one column
  const gutter = gutterFor(true);
  return (
    <>
      {lead}
      {noteLine}
      {older}
      <View style={{ paddingHorizontal: gutter }}>
        <View style={styles.firstRow}>
          <Section title={HUB_LINES.whatItDoes} top={0} testID="hub-does">
            <Description paragraphs={paragraphsOf(entry.description)} />
          </Section>
        </View>
        <Later>
          <Preview entry={entry} wide pad={0} />
          <Section title={HUB_LINES.safetyTitle}>
            <SafetyCard safe={safe} />
          </Section>
          <Section title={HUB_LINES.insideTitle}>
            <Tile pad={22}>
              <InsideCard entry={entry} hashes={safe.hashes} />
            </Tile>
          </Section>
          <Section title={HUB_LINES.infoTitle}>
            <InfoGrid entry={entry} />
          </Section>
          <Audit entry={entry} flush />
          <View style={{ height: 24 }} />
        </Later>
      </View>
    </>
  );
}

// ───────────────────────────────────────────── the top of the page

/**
 * Its picture, name and line, and the buttons. Before the person has it: the verb (Add, Try, Use) in blue, Save on a skill and Share in grey. Once they have it:
 * Remove where the verb was, then the one thing that goes with it, Share, and under them how it stands ("Added · Running").
 */
function Lead({ entry, actions }: { entry: HubEntry; actions: HubActions }) {
  useLanguageUpdates();
  const wide = useWide();
  const size = wide ? "compact" : "default";
  const kept = actions.has(entry);
  const buttons = (
    <View style={wide ? styles.actionsWide : styles.actions}>
      {kept ? (
        <OwnedButtons entry={entry} actions={actions} size={size} />
      ) : (
        <>
          <Verb entry={entry} actions={actions} size={size} />
          {entry.kind === "skill" ? <SaveButton skill={entry} actions={actions} size={size} /> : null}
        </>
      )}
      {wide ? null : <View style={styles.spread} />}
      <ShareButton entry={entry} />
    </View>
  );
  const stands = kept ? <Stands entry={entry} actions={actions} /> : null;
  return (
    <>
      <View style={[styles.head, { paddingHorizontal: gutterFor(wide), gap: wide ? 28 : 16 }]}>
        <Picture entry={entry} size={wide ? 136 : 96} />
        <View style={styles.headWords}>
          <T kind={wide ? "product" : "t2"} accessibilityRole="header">
            {entry.title}
          </T>
          <T kind={wide ? "body" : "sub"} tone="secondary">
            {entry.subtitle}
          </T>
          <View style={[styles.kindLine, { marginTop: wide ? 6 : 0 }]}>
            <T kind={wide ? "sub" : "foot"} tone="tertiary">
              {`${kindWord(entry)} · ${entry.author === undefined ? HUB_LINES.bySylo : HUB_LINES.byAuthor(entry.author)}`}
            </T>
            {/* the Hub's apps are what is in preview: an app says so on its own page (./preview-tag.tsx) */}
            {entry.kind === "app" ? <PreviewTag testID="hub-detail-preview" /> : null}
          </View>
          {wide ? buttons : null}
          {wide ? stands : null}
        </View>
      </View>
      {wide ? null : (
        <View style={[styles.phoneActions, { paddingHorizontal: gutterFor(false) }]}>
          {buttons}
          {stands}
        </View>
      )}
    </>
  );
}

function Verb({ entry, actions, size }: { entry: HubEntry; actions: HubActions; size: "compact" | "default" }) {
  useLanguageUpdates();
  return (
    <Button
      label={actions.label(entry)}
      variant="accent"
      size={size}
      block={false}
      style={styles.verb}
      disabled={!actions.enabled(entry)}
      accessibilityLabel={HUB_LINES.verbTitle(actions.label(entry), entry.title)}
      onPress={() => actions.press(entry)}
      testID={`hub-page-${actions.label(entry).toLowerCase().replace(/\s+/g, "-")}`}
    />
  );
}

/**
 * What the person has, in the buttons: Update first where one is waiting (and Open, for an app with a screen of its own), then Remove in the place Add was, red
 * for what it takes away, then the one thing that goes with it: the app's usage, a built-in app's arrangement, a skill's Try. A soul has only its Stop using.
 */
function OwnedButtons({ entry, actions, size }: { entry: HubEntry; actions: HubActions; size: "compact" | "default" }) {
  useLanguageUpdates();
  const updates = actions.label(entry) === HUB_LINES.update;
  const remove = actions.removeLabel(entry);
  return (
    <>
      {updates ? <Verb entry={entry} actions={actions} size={size} /> : null}
      {actions.canOpen(entry) ? (
        <Button
          label={HUB_LINES.open}
          variant="accent"
          size={size}
          block={false}
          accessibilityLabel={HUB_LINES.verbTitle(HUB_LINES.open, entry.title)}
          onPress={() => actions.open(entry)}
          testID="hub-page-open"
        />
      ) : null}
      <Button
        label={remove}
        variant="danger"
        size={size}
        block={false}
        style={styles.verb}
        disabled={!actions.canRemove(entry)}
        accessibilityLabel={HUB_LINES.verbTitle(remove, entry.title)}
        onPress={() => actions.remove(entry)}
        testID={`hub-page-${remove.toLowerCase().replace(/\s+/g, "-")}`}
      />
      {entry.kind === "app" && entry.isolate !== undefined ? (
        <Button
          label={HUB_LINES.viewUsage}
          variant="soft"
          size={size}
          block={false}
          accessibilityLabel={HUB_LINES.verbColonTitle(HUB_LINES.viewUsage, entry.title)}
          onPress={() => router.push(appUsageHref(entry.id))}
          testID="hub-page-usage"
        />
      ) : entry.kind === "app" ? (
        <Button
          label={HUB_LINES.manage}
          variant="soft"
          size={size}
          block={false}
          accessibilityLabel={HUB_LINES.verbColonTitle(HUB_LINES.manage, entry.title)}
          onPress={() => router.push("/manage-apps")}
          testID="hub-page-manage"
        />
      ) : entry.kind === "skill" ? (
        <Button
          label={HUB_LINES.try}
          variant="soft"
          size={size}
          block={false}
          accessibilityLabel={HUB_LINES.verbTitle(HUB_LINES.try, entry.title)}
          onPress={() => toChat(entry.asks[0] ?? entry.title)}
          testID="hub-page-try"
        />
      ) : null}
    </>
  );
}

/** How what the person has stands, in one quiet line under its buttons ("Added · Running"), and under it what to do about an app that waits or is in trouble. */
export function Stands({ entry, actions }: { entry: HubEntry; actions: HubActions }) {
  useLanguageUpdates();
  const status = actions.status(entry);
  const stands =
    entry.kind === "skill"
      ? HUB_LINES.standsSaved
      : entry.kind === "soul"
        ? HUB_LINES.standsInUse
        : status === undefined
          ? undefined
          : HUB_LINES.standing[status.state];
  const waiting = actions.standing(entry);
  const why = status === undefined ? undefined : standingNote(status.state, waiting);
  return (
    <View style={styles.stands} testID="hub-stands">
      <T kind="foot" tone={status === undefined ? "success" : standingTone(status.state)} style={{ fontWeight: "500" }}>
        {stands === undefined ? HUB_LINES.standsAdded : entry.kind === "skill" ? stands : HUB_LINES.addedLine(stands)}
      </T>
      {why === undefined ? null : (
        <T kind="foot" tone="tertiary">
          {HUB_LINES.standingNote[why]}
        </T>
      )}
      {entry.kind !== "app" || status?.says === undefined ? null : <Says title={entry.title} words={status.says} />}
    </View>
  );
}

/**
 * What the app said of itself, under how it stands: "<Title> says:" and then its words, as one paragraph. The server keeps the line short (one line, at most 80
 * code points), so it is drawn whole and wraps like any other text, never cut: a clamp cuts at the end of the paragraph's direction, which for a line that
 * starts in one direction and runs into the other is where it begins. The words sit between one first-strong isolate pair (`saysText`), so they read from their own
 * start and cannot move the label, which is ours and always first. Plain text, selectable. The box clips to its own lines (`overflow: hidden`), so a string of stacked
 * combining marks cannot draw over the standing above or the line below; a line is never cut, only what is drawn outside its own box.
 */
function Says({ title, words }: { title: string; words: string }) {
  useLanguageUpdates();
  return (
    <View accessible accessibilityLabel={HUB_LINES.says(title, appWords(words))} style={styles.says} testID="hub-says">
      <T kind="foot" tone="tertiary" selectable testID="hub-says-text">
        {saysText(title, words)}
      </T>
    </View>
  );
}

/** Install on a skill's page: a grey capsule beside the blue verb. Once it is installed the page's buttons are Uninstall and Try instead. */
function SaveButton({ skill, actions, size }: { skill: SkillEntry; actions: HubActions; size: "compact" | "default" }) {
  useLanguageUpdates();
  const { keeps } = actions;
  const full = keeps.saved.length >= MAX_SAVED_SKILLS;
  return (
    <Button
      label={HUB_LINES.save}
      variant="soft"
      size={size}
      block={false}
      disabled={full || !keeps.can}
      accessibilityLabel={HUB_LINES.verbTitle(HUB_LINES.save, skill.title)}
      onPress={() => keeps.toggle(skill.id)}
      testID="hub-page-save"
    />
  );
}

/** Share: the platform's sheet where there is one, otherwise the link to the item is copied and the page says so. */
async function shareItem(entry: HubEntry): Promise<void> {
  const how = await shareEntry(entry);
  if (how === "copied") {
    haptic("success");
    tell(HUB_LINES.linkCopied);
  } else if (how === "failed") {
    tell(HUB_LINES.failed);
  }
}

function ShareButton({ entry }: { entry: HubEntry }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <IconButton
      icon={<ShareIcon color={colors.accent.text} />}
      label={HUB_LINES.verbTitle(HUB_LINES.share, entry.title)}
      onPress={() => void shareItem(entry)}
      testID="hub-share"
    />
  );
}

/** A newer soul is out than the one in use: Use replaces it, and the person can go back to how it was. */
function Older({ actions }: { actions: HubActions }) {
  useLanguageUpdates();
  return (
    <View style={styles.older}>
      <T kind="foot" tone="secondary" testID="hub-older">
        {HUB_LINES.older}
      </T>
      <View style={styles.row}>
        <Button
          label={HUB_LINES.goBack}
          variant="soft"
          size="compact"
          block={false}
          disabled={actions.soul.why !== undefined}
          onPress={() => said(actions.soul.goBack(), HUB_LINES.wentBack)}
          testID="hub-go-back"
        />
      </View>
    </View>
  );
}

// ───────────────────────────────────────────── what it shows

/** The page shows something under What it does: an app's screens, a soul's sample chat, a skill's questions to ask. */
const hasPreview = (entry: HubEntry): boolean =>
  entry.kind === "app" ? entry.pictures.length > 0 : entry.kind === "soul" ? entry.sample.length > 0 : entry.asks.length > 0;

/** An app's screens, a soul's example exchanges, a skill's questions to ask: what the page shows of it. Nothing at all where the entry has none. */
function Preview({ entry, wide, pad }: { entry: HubEntry; wide: boolean; pad: number }) {
  useLanguageUpdates();
  if (!hasPreview(entry)) return null;
  const body =
    entry.kind === "app" ? (
      <Screens pictures={entry.pictures} pad={pad} title={entry.title} />
    ) : entry.kind === "soul" ? (
      <SoulExchanges entry={entry} wide={wide} pad={pad} />
    ) : (
      <AskCards asks={entry.asks} wide={wide} pad={pad} />
    );
  const title = entry.kind === "app" ? HUB_LINES.previewTitle : entry.kind === "soul" ? HUB_LINES.sample : HUB_LINES.asksTitle;
  const note = entry.kind === "skill" ? HUB_LINES.asksNote : undefined;
  if (wide) {
    return (
      <Section title={title} {...(note === undefined ? {} : { note })}>
        {body}
      </Section>
    );
  }
  return (
    <View style={styles.preview}>
      <View style={[styles.previewTitle, { marginHorizontal: pad + 4 }]}>
        <T kind="heading" accessibilityRole="header">
          {title}
        </T>
        {note === undefined ? null : (
          <T kind="foot" tone="tertiary" style={{ marginTop: 2 }}>
            {note}
          </T>
        )}
      </View>
      {body}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", paddingTop: 8 },
  headWords: { flex: 1, minWidth: 0, gap: 2 },
  kindLine: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, alignItems: "center" },
  actionsWide: { flexDirection: "row", gap: 10, alignItems: "center", marginTop: 14 },
  phoneActions: { marginTop: 16 },
  spread: { flex: 1 },
  says: { overflow: "hidden" },
  verb: { minWidth: 84 },
  stands: { marginTop: 10, gap: 2 },
  note: { paddingBottom: 10, marginTop: 10 },
  older: { paddingHorizontal: gutterFor(false), paddingBottom: 10, gap: 8 },
  row: { flexDirection: "row" },
  flex: { flex: 1, minWidth: 0 },
  firstRow: { marginTop: 44 },
  info: { marginTop: 24 },
  infoTitle: { marginHorizontal: 4, marginBottom: 2 },
  preview: { marginTop: 24 },
  previewTitle: { marginBottom: 10 },
});
