/**
 * A person's invite, opened (`/i`, design §7.4 and §7.6), in a build with people. The link comes from the system (+native-intent.ts, held in
 * memory: ./invite-link.ts), from the web build's own address (taken once, and the address cleaned), or from a paste here. The People object
 * looks at it (core/people/redeem.ts) and a name is shown only once every check passed.
 *
 *            (🦊)
 *   Sam invited you
 *   Only join if you know Sam.
 *   [ Join ]
 *     Not now
 *
 *   → You and Sam are connected
 *     Sam can now see your card, and you can see theirs.
 *     (🦔) Is Sam family?            your Sylo's question, here and never in a chat
 *          Only you see this.
 *     [ Friends ] [ Family ] [ Trusted ]
 *       Skip
 *   → (🦔) Is this the Sam on your Sam Lee page?   once, where a person page matches (./PageLinkParts.tsx)
 *     [ Yes ] [ Not this one ]  Skip
 *
 * The other states, each in one plain line: no longer valid; your own invite; already connected (their page); update Sylo or ask for a new
 * link (a link of another form); open it on your phone (the web and the desktop app); Terms needed (the Terms sheet, then Join again); can't
 * accept now; couldn't check ("Ask Sam for a new link"); try later and offline (Try again); Stop all sharing still finishing; your card first.
 * Nothing is read from the clipboard until the person asks (Paste an invite link; iOS asks "Allow Paste" first).
 */
import { Trans } from "@lingui/react/macro";
import type { InviteLinkError } from "@sylo/protocol/invite-link";
import * as Clipboard from "expo-clipboard";
import { type Href, router, useIsFocused } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import { buildSettings } from "@/core/config/build-settings";
import { drawnCreature } from "@/core/people/contact-store";
import { LABELS, type Label } from "@/core/people/link-records";
import type { ContactsRead, People } from "@/core/people/people";
import { announce, useTheme } from "@/design";
import { PairShell } from "@/features/pairing/PairShell";
import { ErrorLine } from "@/features/settings/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";
import { Button, DeclineButton, Field, Text } from "@/ui";
import { leaveSheet } from "@/ui/leave-sheet";
import { INVITE_ROUTES, type OpenedInvite, onOpenedInvite, readInviteHere, takeOpenedInvite } from "./invite-link";
import { createInviteOpen, type InvitePhase } from "./invite-stores";
import { INVITE_WORDS, linkErrorWords, lookWords, triesAgain } from "./invite-words";
import { PageOffer } from "./PageLinkParts";
import { CreatureDisc } from "./PeopleParts";
import { joinOffer } from "./page-link";
import { labelChipName, labelWord } from "./people-words";
import { agreeToTerms, TermsSheet } from "./TermsSheet";
import { usePersonPages } from "./use-person-pages";

const LINK_ERRORS: ReadonlySet<string> = new Set(["groups_not_yet", "not_an_invite_link", "invite_too_old", "unknown_invite_version", "malformed_invite"]);

export interface InviteOpenHandlers {
  readonly onType: (text: string) => void;
  readonly onPaste: () => void;
  readonly onJoin: () => void;
  readonly onAgain: () => void;
  readonly onLeave: () => void;
  readonly onTermsContinue: () => void;
  readonly onTermsLater: () => void;
  readonly onFamily: (label: Label | undefined) => void;
  readonly onOpenPage: (id: string) => void;
  readonly onMakeCard: () => void;
}

export interface InviteOpenProps extends InviteOpenHandlers {
  readonly phase: InvitePhase;
  /** The person's own Sylo, whose question "Is Sam family?" is. */
  readonly sylo: string;
  readonly answering: boolean;
  readonly typed: string;
  /** What the pasted text read as, when it isn't an invite (an invite is looked at at once). */
  readonly typedReading: InviteLinkError | undefined;
  readonly nothingToPaste: boolean;
  /** What follows the family question once it's answered: the Mepedia offer comes here (PR 10). */
  readonly next?: ReactNode;
}

const back = () => leaveSheet(router, "/" as Href);

export function InviteOpenScreen() {
  const links = useSession((s) => s.links);
  return <InviteOpenLive people={links} />;
}

function InviteOpenLive({ people }: { people: People | undefined }) {
  const species = useOnboarding((s) => s.species);
  const store = useMemo(() => (people === undefined ? undefined : createInviteOpen(people, { acceptTerms: agreeToTerms, say: speak })), [people]);
  const fallback = useMemo(() => createNoPeople(), []);
  const flow = store ?? fallback;
  const phase = useStore(flow, (s) => s.phase);
  const answering = useStore(flow, (s) => s.answering);
  // the one-time Mepedia offer, once the family question is answered: only where a person page matches the name they joined under
  const { pages } = usePersonPages();
  const joined = phase.kind === "joined" && !phase.asking && people !== undefined ? phase.contact : undefined;
  // every contact, read once the question is answered: no offer until then, so a page another contact has is never offered
  const [contacts, setContacts] = useState<ContactsRead | undefined>(undefined);
  const joinedId = joined?.id;
  useEffect(() => {
    setContacts(undefined);
    if (joinedId === undefined || people === undefined) return;
    let live = true;
    void people.contacts().then(
      (read) => {
        if (live) setContacts(read);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [joinedId, people]);
  const candidates = joined === undefined ? [] : joinOffer(joined, pages, contacts);
  const [typed, setTyped] = useState("");
  const [nothingToPaste, setNothingToPaste] = useState(false);
  // the link last looked at, for Try again: in this screen's memory alone
  const last = useRef<string | undefined>(undefined);
  const environment = buildSettings().env ?? "";

  const take = (taken: OpenedInvite | undefined) => {
    if (taken === undefined) return;
    setTyped("");
    setNothingToPaste(false);
    if (taken.link !== undefined) {
      look(taken.link);
    } else if (taken.reading !== undefined && taken.reading !== "invite") {
      flow.getState().refuse(taken.reading);
    }
  };
  const look = (link: string) => {
    last.current = link;
    if (people === undefined) {
      // no People here: a browser logged in through a phone, or a phone not signed in yet
      flow.getState().refuse(Platform.OS === "web" ? "use_phone" : "signed_out");
      return;
    }
    void flow.getState().open(link);
  };

  useEffect(() => {
    const stop = flow.getState().start();
    take(takeOpenedInvite(INVITE_ROUTES.person));
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow]);
  // a link opened while the screen is on top: the router keeps this screen, so the new link replaces what it showed
  const focused = useIsFocused();
  useEffect(
    () => (focused ? onOpenedInvite(INVITE_ROUTES.person, take) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focused, flow],
  );

  const type = (text: string) => {
    setNothingToPaste(false);
    setTyped(text);
    if (readInviteHere(text, environment) === "invite") look(text.trim());
  };
  const paste = async () => {
    const text = await Clipboard.getStringAsync().catch(() => "");
    if (text.trim() === "") {
      setNothingToPaste(true);
      return;
    }
    type(text);
  };
  const typedReading = typed.trim() === "" ? undefined : readInviteHere(typed, environment);

  return (
    <InviteOpenView
      phase={phase}
      sylo={species}
      answering={answering}
      typed={typed}
      typedReading={typedReading === "invite" ? undefined : (typedReading as InviteLinkError | undefined)}
      nothingToPaste={nothingToPaste}
      onType={type}
      onPaste={() => void paste()}
      onJoin={() => void flow.getState().join()}
      onAgain={() => {
        if (phase.kind === "not_joined") void flow.getState().join();
        else if (last.current !== undefined) look(last.current);
      }}
      onLeave={back}
      onTermsContinue={() => void flow.getState().termsContinue()}
      onTermsLater={() => flow.getState().termsLater()}
      onFamily={(label) => void flow.getState().answerFamily(label)}
      onOpenPage={(id) => openSettingsPage(`people/${encodeURIComponent(id)}`)}
      onMakeCard={() => openSettingsPage("people/card")}
      next={
        joined !== undefined && people !== undefined && candidates.length > 0 ? (
          <PageOffer people={people} contact={joined} candidates={candidates} sylo={species} />
        ) : undefined
      }
    />
  );
}

/** The flow where this device has no People object: every link reads as why it can't be opened here. */
function createNoPeople() {
  return createInviteOpen(
    {
      openLink: async () => ({ state: Platform.OS === "web" ? "use_phone" : "signed_out" }),
    } as unknown as People,
    { acceptTerms: async () => false },
  );
}

function speak(text: string) {
  announce(text, { shownIn: "live-region" });
}

/** The screen as drawn, from its state alone (the render tests draw every state through it). */
export function InviteOpenView(props: InviteOpenProps) {
  useLanguageUpdates();
  const { phase } = props;
  return (
    <PairShell onBack={props.onLeave}>
      <View style={styles.body}>
        {phase.kind === "empty" ? <Paste {...props} /> : null}
        {phase.kind === "reading" ? <Reading /> : null}
        {phase.kind === "refused" ? <Refused state={phase.state} {...props} /> : null}
        {phase.kind === "terms" && phase.inviter === undefined ? <Refused {...props} state="terms_required" /> : null}
        {phase.kind === "ready" || phase.kind === "joining" || phase.kind === "not_joined" || (phase.kind === "terms" && phase.inviter !== undefined) ? (
          <Invited {...props} phase={phase} />
        ) : null}
        {phase.kind === "joined" ? <Joined {...props} phase={phase} /> : null}
      </View>
      {phase.kind === "terms" ? <TermsSheet onContinue={props.onTermsContinue} onLater={props.onTermsLater} /> : null}
    </PairShell>
  );
}

function Heading({ title, line }: { title: string; line?: string }) {
  return (
    <View style={styles.heading}>
      <Text variant="title.large" align="center" accessibilityRole="header">
        {title}
      </Text>
      {line === undefined ? null : (
        <Text variant="body" color="secondary" align="center">
          {line}
        </Text>
      )}
    </View>
  );
}

function Paste({ typed, typedReading, nothingToPaste, onType, onPaste, onLeave }: InviteOpenProps) {
  const line = nothingToPaste ? INVITE_WORDS.nothingToPaste() : typedReading === undefined ? undefined : linkErrorWords(typedReading);
  return (
    <>
      <Heading title={INVITE_WORDS.pasteTitle()} line={INVITE_WORDS.pasteLine()} />
      <Field
        accessibilityLabel={INVITE_WORDS.pasteField()}
        placeholder={INVITE_WORDS.paste()}
        value={typed}
        onChangeText={onType}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        keyboardType="url"
        multiline
        testID="invite-field"
      />
      {line === undefined ? null : (
        <Text variant="footnote" color="secondary" align="center" accessibilityLiveRegion="polite" testID="invite-reading">
          {line}
        </Text>
      )}
      <View style={styles.actions}>
        <Button label={INVITE_WORDS.paste()} onPress={onPaste} testID="invite-paste" />
        <DeclineButton label={INVITE_WORDS.notNow()} onPress={onLeave} style={styles.center} testID="invite-leave" />
      </View>
    </>
  );
}

function Reading() {
  const { colors } = useTheme();
  return (
    <View style={styles.reading} accessible accessibilityLabel={INVITE_WORDS.reading()} accessibilityLiveRegion="polite" testID="invite-checking">
      <ActivityIndicator color={colors.text.secondary} />
      <Text variant="subheadline" color="secondary" align="center">
        {INVITE_WORDS.reading()}
      </Text>
    </View>
  );
}

function refusedTitle(state: string): string {
  if (state === "own_invite") return INVITE_WORDS.ownTitle();
  if (state === "use_phone") return INVITE_WORDS.phoneTitle();
  if (triesAgain(state) || state === "rate_limited" || state === "restricted") return INVITE_WORDS.waitTitle();
  return INVITE_WORDS.problemTitle();
}

function Refused({ state, onAgain, onLeave }: InviteOpenProps & { state: string }) {
  const line = LINK_ERRORS.has(state) ? linkErrorWords(state as InviteLinkError) : lookWords(state);
  useEffect(() => announce(line, { shownIn: "live-region" }), [line]);
  return (
    <>
      <Heading title={refusedTitle(state)} />
      <Text variant="body" color="secondary" align="center" accessibilityLiveRegion="polite" testID="invite-refused">
        {line}
      </Text>
      <View style={styles.actions}>
        {triesAgain(state) ? <Button label={INVITE_WORDS.tryAgain()} onPress={onAgain} testID="invite-again" /> : null}
        <DeclineButton label={INVITE_WORDS.done()} onPress={onLeave} style={styles.center} testID="invite-leave" />
      </View>
    </>
  );
}

function Invited({
  phase,
  onJoin,
  onAgain,
  onLeave,
  onOpenPage,
  onMakeCard,
}: InviteOpenProps & { phase: Extract<InvitePhase, { kind: "ready" | "joining" | "not_joined" | "terms" }> }) {
  const { inviter } = phase;
  if (inviter === undefined) return null;
  const failed = phase.kind === "not_joined" ? phase.state : undefined;
  return (
    <>
      <View style={styles.hero}>
        <CreatureDisc creature={drawnCreature(inviter.creature)} size={88} />
      </View>
      {inviter.already ? (
        <>
          <Heading title={INVITE_WORDS.already(inviter.name)} line={INVITE_WORDS.alreadyLine()} />
          <View style={styles.actions}>
            {inviter.contactId === undefined ? null : (
              <Button label={INVITE_WORDS.openPage()} onPress={() => onOpenPage(inviter.contactId ?? "")} testID="invite-open-page" />
            )}
            <DeclineButton label={INVITE_WORDS.done()} onPress={onLeave} style={styles.center} testID="invite-leave" />
          </View>
        </>
      ) : (
        <>
          <Heading title={INVITE_WORDS.invited(inviter.name)} line={INVITE_WORDS.onlyIfYouKnow(inviter.name)} />
          {failed === undefined ? null : <ErrorLine text={lookWords(failed, failed === "unchecked" ? undefined : inviter.name)} style={styles.center} />}
          <View style={styles.actions}>
            {failed === "no_card" ? (
              <Button label={INVITE_WORDS.makeCard()} onPress={onMakeCard} testID="invite-make-card" />
            ) : (
              <Button
                label={failed !== undefined && triesAgain(failed) ? INVITE_WORDS.tryAgain() : INVITE_WORDS.join()}
                onPress={failed !== undefined && triesAgain(failed) ? onAgain : onJoin}
                loading={phase.kind === "joining"}
                busyLabel={INVITE_WORDS.joining()}
                accessibilityHint={INVITE_WORDS.joinHint(inviter.name)}
                disabled={failed !== undefined && !triesAgain(failed) && failed !== "no_card"}
                testID="invite-join"
              />
            )}
            <DeclineButton label={INVITE_WORDS.notNow()} onPress={onLeave} style={styles.center} testID="invite-leave" />
          </View>
        </>
      )}
    </>
  );
}

function Joined({ phase, sylo, answering, next, onFamily, onLeave }: InviteOpenProps & { phase: Extract<InvitePhase, { kind: "joined" }> }) {
  const { inviter } = phase;
  useEffect(() => announce(INVITE_WORDS.joined(inviter.name), { shownIn: "live-region" }), [inviter.name]);
  return (
    <>
      <View style={styles.hero}>
        <CreatureDisc creature={drawnCreature(inviter.creature)} size={88} />
      </View>
      <Heading title={INVITE_WORDS.joined(inviter.name)} line={INVITE_WORDS.joinedLine(inviter.name)} />
      {phase.asking ? (
        // the person's own Sylo asks, here on the screen: an app prompt in its voice, never a message in a chat
        <View style={styles.question} accessibilityRole="radiogroup" aria-label={INVITE_WORDS.familyGroup(inviter.name)}>
          <View style={styles.asker}>
            <CreatureDisc creature={drawnCreature(sylo)} size={32} />
            <View style={styles.askWords}>
              <Text variant="headline">{INVITE_WORDS.family(inviter.name)}</Text>
              <Text variant="footnote" color="secondary">
                <Trans>Only you see this.</Trans>
              </Text>
            </View>
          </View>
          {LABELS.map((label) => (
            <Button
              key={label}
              variant="secondary"
              label={labelWord(label)}
              accessibilityLabel={labelChipName(label)}
              onPress={() => onFamily(label)}
              disabled={answering}
              testID={`invite-label-${label}`}
            />
          ))}
          <DeclineButton label={INVITE_WORDS.skip()} onPress={() => onFamily(undefined)} disabled={answering} style={styles.center} testID="invite-skip" />
        </View>
      ) : (
        <View style={styles.actions}>
          {next}
          <Button label={INVITE_WORDS.done()} onPress={onLeave} testID="invite-done" />
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16, paddingTop: 24 },
  heading: { gap: 8 },
  hero: { alignItems: "center" },
  reading: { alignItems: "center", gap: 12, paddingVertical: 32 },
  actions: { gap: 8, marginTop: 8 },
  center: { alignSelf: "center" },
  question: { gap: 10, marginTop: 8 },
  asker: { flexDirection: "row", gap: 12, alignItems: "flex-start", marginBottom: 4 },
  askWords: { flex: 1, gap: 2 },
});
