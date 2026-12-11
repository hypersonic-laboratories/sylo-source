/**
 * A page of the Hub: an entry's page (./HubDetail.tsx) laid out as the item page, or the page of the skills you saved. An entry that is not in the Hub's
 * catalogue says so.
 *
 * A page is addressed by the entry's id (`/hub/page?id=coach`); `your-skills` is the page of the ones you saved. An id the Hub doesn't list says so.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { View } from "react-native";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button } from "@/ui";
import type { Catalogue, HubEntry, SkillEntry } from "./catalogue";
import { withUnlistedFixture } from "./dev-fixture";
import { HubFrame, leaveHub } from "./frame";
import { gutterFor } from "./gutter";
import { HubDetail } from "./HubDetail";
import { T } from "./look";
import { EntryRow, Header } from "./parts";
import { yourSkillIds } from "./saved";
import { YOUR_SKILLS_ID } from "./shelves";
import { type HubActions, said, useHubActions } from "./use-actions";
import { useHub } from "./use-hub";
import { useRoutineSkills } from "./use-routine-skills";
import { useSavedSkills } from "./use-saved";
import { shelvesFor } from "./use-shelves";
import { HUB_LINES, whyNotLine } from "./words";

export function HubPage() {
  const { id, fixture } = useLocalSearchParams<{ id?: string; fixture?: string }>();
  const hub = useHub();
  const catalogue = hub.status === "ready" ? withUnlistedFixture(hub.catalogue, fixture) : undefined;
  const shelves = useMemo(() => (catalogue === undefined ? undefined : shelvesFor(catalogue)), [catalogue]);
  const actions = useHubActions(shelves?.souls ?? []);
  // An entry kept off every list (rule 29), and a pod app, which is on no shelf, are found by their id alone.
  const entry =
    shelves === undefined
      ? undefined
      : ([...shelves.apps, ...shelves.skills, ...shelves.souls, ...(catalogue?.apps.filter((each) => each.pod) ?? [])] as HubEntry[]).find(
          (each) => each.id === id,
        );
  const detail = entry !== undefined && id !== YOUR_SKILLS_ID;

  return (
    <HubFrame testID={entry === undefined ? "hub-page-missing-frame" : `hub-page-${entry.id}`} header={<Header onBack={leaveHub} />} grouped={detail}>
      {id === YOUR_SKILLS_ID && shelves !== undefined ? (
        <YourSkills skills={shelves.skills} actions={actions} />
      ) : entry === undefined ? (
        <Missing hub={hub.status} catalogue={catalogue} id={id} actions={actions} />
      ) : (
        <HubDetail entry={entry} actions={actions} />
      )}
      <View style={{ height: 8 }} />
    </HubFrame>
  );
}

// ───────────────────────────────────────────── pieces

function Missing({ hub, catalogue, id, actions }: { hub: string; catalogue: Catalogue | undefined; id: string | undefined; actions: HubActions }) {
  useLanguageUpdates();
  const { soul } = actions;
  const whyNot = whyNotLine(soul.why);
  const gone = catalogue?.withdrawn.find((each) => each.id === id);
  return (
    <View style={{ paddingHorizontal: gutterFor(false), paddingTop: 16, gap: 12 }}>
      {gone === undefined ? (
        <T kind="body" tone="secondary" testID="hub-page-missing">
          {hub === "loading" ? HUB_LINES.loading : hub === "unavailable" ? HUB_LINES.unavailable : HUB_LINES.notHere}
        </T>
      ) : (
        // an entry the Hub withdrew (hub spec, rule 28): its page keeps the entry's own head, with a notice and nothing to add
        <Withdrawn gone={gone} />
      )}
      {catalogue !== undefined && soul.inUse === id ? (
        <>
          <View style={{ flexDirection: "row" }}>
            <Button
              label={HUB_LINES.goBack}
              variant="soft"
              block={false}
              disabled={soul.why !== undefined}
              onPress={() => said(soul.goBack(), HUB_LINES.wentBack)}
              testID="hub-go-back"
            />
          </View>
          {whyNot !== undefined ? (
            <T kind="foot" tone="secondary">
              {whyNot}
            </T>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function Withdrawn({ gone }: { gone: Catalogue["withdrawn"][number] }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = gone.title ?? gone.id;
  return (
    <View testID="hub-page-withdrawn">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <View
          style={{
            width: 96,
            height: 96,
            borderRadius: 22,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.bg.surface,
            boxShadow: `inset 0 0 0 1px ${colors.border.subtle}`,
          }}
        >
          <T kind="t2" tone="tertiary">
            {name.charAt(0).toUpperCase()}
          </T>
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <T kind="t2" accessibilityRole="header">
            {name}
          </T>
          <T kind="foot" tone="tertiary">
            {`${HUB_LINES.withdrawnKind} · ${gone.author === undefined ? HUB_LINES.bySylo : HUB_LINES.byAuthor(gone.author)}`}
          </T>
        </View>
      </View>
      <View
        style={{
          marginTop: 24,
          padding: 16,
          borderRadius: 20,
          gap: 4,
          boxShadow: `inset 0 0 0 1px ${colors.border.subtle}`,
          backgroundColor: colors.bg.surface,
        }}
      >
        <T kind="rowTitle">{HUB_LINES.withdrawnTitle}</T>
        <T kind="foot" tone="secondary">
          {HUB_LINES.withdrawnPage}
        </T>
        {gone.kind === "app" ? (
          <T kind="foot" tone="secondary">
            {HUB_LINES.withdrawnApp}
          </T>
        ) : null}
      </View>
    </View>
  );
}

function Rule({ inset = 0 }: { inset?: number }) {
  const { colors } = useTheme();
  return <View style={{ height: 1, marginLeft: inset, backgroundColor: colors.separator }} />;
}

// ───────────────────────────────────────────── your skills

/** The skills you saved, which your Sylo reaches for first, and the ones your routines use. */
function YourSkills({ skills, actions }: { skills: readonly SkillEntry[]; actions: HubActions }) {
  useLanguageUpdates();
  const keeps = useSavedSkills();
  const kept = useRoutineSkills();
  const mine = yourSkillIds(keeps.saved, kept)
    .map((id) => skills.find((skill) => skill.id === id))
    .filter((skill): skill is SkillEntry => skill !== undefined);
  return (
    <View style={{ paddingHorizontal: gutterFor(false) }} testID="hub-your-skills-page">
      <T kind="large" accessibilityRole="header" style={{ paddingTop: 8 }}>
        {HUB_LINES.yourSkillsTitle}
      </T>
      <T kind="sub" tone="tertiary" style={{ marginTop: 4, marginBottom: 14 }}>
        {HUB_LINES.yourSkillsNote}
      </T>
      {mine.length === 0 ? (
        <T kind="body" tone="secondary">
          {HUB_LINES.skillsEmpty}
        </T>
      ) : null}
      {mine.map((skill, at) => {
        const routines = kept.get(skill.id);
        const saved = keeps.saved.includes(skill.id);
        const note =
          routines === undefined
            ? undefined
            : saved
              ? `${HUB_LINES.yourSkillsSaved} · ${HUB_LINES.yourSkillsUsedBy(routines)}`
              : HUB_LINES.yourSkillsUsedBy(routines);
        return (
          <View key={skill.id}>
            {at > 0 ? <Rule inset={76} /> : null}
            <EntryRow entry={skill} actions={actions} note={note} onOpen={() => router.push({ pathname: "/hub/page", params: { id: skill.id } })} />
          </View>
        );
      })}
    </View>
  );
}
