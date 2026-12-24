/**
 * A person's invite, opened (`/i`, design §7.4 and §7.6), in a build with people. The link comes from the system (+native-intent.ts, held in
 * memory: ./invite-link.ts), from the web build's own address (taken once, and the address cleaned), or from a paste here. The People object
 * looks at it (core/people/redeem.ts) and a name is shown only once every check passed.
 *
 *              (S)
 *        Sam invited you
 *   Only join if you know Sam.
 *
 *   [         Join          ]        the answers are pinned to the bottom on a phone, and under the words on a wide window
 *           Not now
 *
 *   →          (HA)(S)
 *         You’re connected
 *   You and Sam can now see each other’s cards.
 *
 *       How do you know Sam?         asked here, once, and never in a chat; no creature beside it, which would read as a picture of Sam
 *        Only you see this.
 *   [ Friends ][ Family ][ Trusted ]
 *             Skip
 *   →  Is this the Sam on your Sam Lee page?   once, where a person page matches (./PageLinkParts.tsx)
 *     [ Yes ][ Not this one ]  Skip,  then Done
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
import { LABELS, type Label } from "@/core/people/link-records";
import type { ContactsRead, MyCard, People } from "@/core/people/people";
import { announce, typeScale, useTheme } from "@/design";
import { PairShell } from "@/features/pairing/PairShell";
import { ErrorLine } from "@/features/settings/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";
import { Button, DeclineButton, EvenOptions, Field, labelWidth, Text } from "@/ui";
import { leaveSheet } from "@/ui/leave-sheet";
import { useFontScale } from "@/ui/useFontScale";
import { INVITE_ROUTES, type OpenedInvite, onOpenedInvite, readInviteHere, takeOpenedInvite } from "./invite-link";
import { createInviteOpen, createNoPeopleOpen, type InvitePhase, type Inviter } from "./invite-stores";
import { INVITE_WORDS, linkErrorWords, lookWords, triesAgain } from "./invite-words";
import { PageOffer } from "./PageLinkParts";
import { PersonDisc } from "./PersonDisc";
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
  /** The two people a join connected: the person's own card, once read, and the other's photo, once it came. */
  readonly mine?: Pick<MyCard, "account" | "name" | "photo"> | undefined;
  readonly photo?: string | undefined;
  readonly answering: boolean;
  readonly typed: string;
  /** What the pasted text read as, when it isn't an invite (an invite is looked at at once). */
  readonly typedReading: InviteLinkError | undefined;
  readonly nothingToPaste: boolean;
  /** What follows the question once it's answered: the Mepedia offer. Done waits until it's answered too. */
  readonly next?: ReactNode;
  /** Whether what follows is still being worked out: no Done yet, so it isn't swapped for the offer under a thumb. */
  readonly settling?: boolean;
}

const back = () => leaveSheet(router, "/" as Href);

export function InviteOpenScreen() {
  const links = useSession((s) => s.links);
  return <InviteOpenLive people={links} />;
}

function InviteOpenLive({ people }: { people: People | undefined }) {
  const store = useMemo(() => (people === undefined ? undefined : createInviteOpen(people, { acceptTerms: agreeToTerms, say: speak })), [people]);
  const fallback = useMemo(() => createNoPeopleOpen(Platform.OS === "web" ? "use_phone" : "signed_out"), []);
  const flow = store ?? fallback;
  const phase = useStore(flow, (s) => s.phase);
  const answering = useStore(flow, (s) => s.answering);
  // the one-time Mepedia offer, once the family question is answered: only where a person page matches the name they joined under
  const { pages, loading: pagesLoading } = usePersonPages();
  const joined = phase.kind === "joined" && !phase.asking && people !== undefined ? phase.contact : undefined;
  // every contact, read once the question is answered: no offer until then, so a page another contact has is never offered
  const [contacts, setContacts] = useState<ContactsRead | undefined>(undefined);
  const shownOffer = useRef(false);
  const [settledId, setSettledId] = useState<string | undefined>(undefined);
  const joinedId = joined?.id;
  useEffect(() => {
    setContacts(undefined);
    setSettledId(undefined);
    if (joinedId === undefined || people === undefined) return;
    let live = true;
    // the contacts may wait behind the photos a join starts: Done comes anyway, and the People page makes the offer later
    const late = setTimeout(() => {
      if (!shownOffer.current) setOffered(joinedId);
    }, SETTLE_MS);
    void people.contacts().then(
      (read) => {
        if (!live) return;
        setContacts(read);
        setSettledId(joinedId);
      },
      () => {
        if (live) setSettledId(joinedId);
      },
    );
    return () => {
      live = false;
      clearTimeout(late);
    };
  }, [joinedId, people]);
  const candidates = joined === undefined ? [] : joinOffer(joined, pages, contacts);
  const [offered, setOffered] = useState<string | undefined>(undefined);
  shownOffer.current = settledId === joinedId && candidates.length > 0;
  // once Done has shown, nothing takes its place
  const nothingNext = joinedId !== undefined && settledId === joinedId && !pagesLoading && candidates.length === 0;
  useEffect(() => {
    if (nothingNext) setOffered(joinedId);
  }, [nothingNext, joinedId]);
  const { mine, photo } = usePair(people, phase.kind === "joined" ? phase.contact.id : undefined);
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
      mine={mine}
      photo={photo}
      settling={joinedId !== undefined && offered !== joinedId && (settledId !== joinedId || (pagesLoading && candidates.length === 0))}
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
        joined !== undefined && people !== undefined && candidates.length > 0 && offered !== joinedId ? (
          <PageOffer people={people} contact={joined} candidates={candidates} centred onDone={() => setOffered(joinedId)} />
        ) : undefined
      }
    />
  );
}

/** The discs of a join, while it is on screen: the person's own card and the other's photo, which may come a moment after the join. */
function usePair(people: People | undefined, contactId: string | undefined): { readonly mine: MyCard | undefined; readonly photo: string | undefined } {
  const [pair, setPair] = useState<{ readonly mine: MyCard | undefined; readonly photo: string | undefined }>({ mine: undefined, photo: undefined });
  useEffect(() => {
    setPair({ mine: undefined, photo: undefined });
    if (people === undefined || contactId === undefined) return;
    let live = true;
    const read = () =>
      void people.load().then(
        (view) => {
          if (!live || view.state !== "ready") return;
          setPair({ mine: view.myCard, photo: view.contacts.find((each) => each.id === contactId)?.photo });
        },
        () => undefined,
      );
    read();
    const stop = people.subscribe(read);
    return () => {
      live = false;
      stop();
    };
  }, [people, contactId]);
  return pair;
}

function speak(text: string) {
  announce(text, { shownIn: "live-region" });
}

/** The screen as drawn, from its state alone (the render tests draw every state through it). */
export function InviteOpenView(props: InviteOpenProps) {
  useLanguageUpdates();
  const { phase } = props;
  const { body, footer } = parts(props);
  // at the largest text the answers scroll with the page: pinned, a tall group could run past a small phone's screen
  const large = useFontScale() > LARGE_TEXT;
  return (
    // a field stays at the top, over the keyboard; everything else sits in the middle, with its answers at the bottom
    <PairShell onBack={props.onLeave} centered={phase.kind !== "empty" && !large} inlineFooter={large} footer={footer}>
      <View style={styles.body}>{body}</View>
      {phase.kind === "terms" ? <TermsSheet onContinue={props.onTermsContinue} onLater={props.onTermsLater} /> : null}
    </PairShell>
  );
}

function parts(props: InviteOpenProps): { readonly body: ReactNode; readonly footer?: ReactNode } {
  const { phase } = props;
  switch (phase.kind) {
    case "empty":
      return { body: <Paste {...props} />, footer: <PasteActs {...props} /> };
    case "reading":
      return { body: <Reading /> };
    case "refused":
      return { body: <Refused state={phase.state} />, footer: <RefusedActs state={phase.state} {...props} /> };
    case "joined":
      return { body: <Joined {...props} inviter={phase.inviter} />, footer: <JoinedActs {...props} phase={phase} /> };
    default: {
      const { inviter } = phase;
      if (inviter === undefined) return { body: <Refused state="terms_required" />, footer: <RefusedActs {...props} state="terms_required" /> };
      const failed = phase.kind === "not_joined" ? phase.state : undefined;
      return {
        body: <Invited inviter={inviter} failed={failed} />,
        footer: <InvitedActs {...props} inviter={inviter} failed={failed} joining={phase.kind === "joining"} />,
      };
    }
  }
}

function Heading({ title, line }: { title: string; line?: string }) {
  return (
    <View style={styles.heading}>
      <Text variant="title.large" align="center" accessibilityRole="header" accessibilityLiveRegion="polite">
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

function Paste({ typed, typedReading, nothingToPaste, onType }: InviteOpenProps) {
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
    </>
  );
}

function PasteActs({ onPaste, onLeave }: InviteOpenProps) {
  return (
    <View style={styles.actions}>
      <Button label={INVITE_WORDS.paste()} onPress={onPaste} testID="invite-paste" />
      <DeclineButton label={INVITE_WORDS.notNow()} onPress={onLeave} style={styles.center} testID="invite-leave" />
    </View>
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

function Refused({ state }: { state: string }) {
  const line = LINK_ERRORS.has(state) ? linkErrorWords(state as InviteLinkError) : lookWords(state);
  useEffect(() => announce(line, { shownIn: "live-region" }), [line]);
  return (
    <View style={styles.heading}>
      <Heading title={refusedTitle(state)} />
      <Text variant="body" color="secondary" align="center" accessibilityLiveRegion="polite" testID="invite-refused">
        {line}
      </Text>
    </View>
  );
}

function RefusedActs({ state, onAgain, onLeave }: InviteOpenProps & { state: string }) {
  const again = triesAgain(state);
  return (
    <View style={styles.actions}>
      {again ? <Button label={INVITE_WORDS.tryAgain()} onPress={onAgain} testID="invite-again" /> : null}
      {again ? (
        <DeclineButton label={INVITE_WORDS.done()} onPress={onLeave} style={styles.center} testID="invite-leave" />
      ) : (
        <Button variant="secondary" label={INVITE_WORDS.done()} onPress={onLeave} testID="invite-leave" />
      )}
    </View>
  );
}

function Invited({ inviter, failed }: { inviter: Inviter; failed: string | undefined }) {
  return (
    <>
      <View style={styles.hero}>
        <PersonDisc name={inviter.name} account={inviter.account} size={DISC} />
      </View>
      {inviter.already ? (
        <Heading title={INVITE_WORDS.already(inviter.name)} line={INVITE_WORDS.alreadyLine()} />
      ) : (
        <>
          <Heading title={INVITE_WORDS.invited(inviter.name)} line={INVITE_WORDS.onlyIfYouKnow(inviter.name)} />
          {failed === undefined ? null : <ErrorLine text={lookWords(failed, failed === "unchecked" ? undefined : inviter.name)} style={styles.center} />}
        </>
      )}
    </>
  );
}

function InvitedActs({
  inviter,
  failed,
  joining,
  onJoin,
  onAgain,
  onLeave,
  onOpenPage,
  onMakeCard,
}: InviteOpenProps & { inviter: Inviter; failed: string | undefined; joining: boolean }) {
  if (inviter.already) {
    return (
      <View style={styles.actions}>
        {inviter.contactId === undefined ? null : (
          <Button label={INVITE_WORDS.openPage()} onPress={() => onOpenPage(inviter.contactId ?? "")} testID="invite-open-page" />
        )}
        <DeclineButton label={INVITE_WORDS.done()} onPress={onLeave} style={styles.center} testID="invite-leave" />
      </View>
    );
  }
  const again = failed !== undefined && triesAgain(failed);
  return (
    <View style={styles.actions}>
      {failed === "no_card" ? (
        <Button label={INVITE_WORDS.makeCard()} onPress={onMakeCard} testID="invite-make-card" />
      ) : (
        <Button
          label={again ? INVITE_WORDS.tryAgain() : INVITE_WORDS.join()}
          onPress={again ? onAgain : onJoin}
          loading={joining}
          busyLabel={INVITE_WORDS.joining()}
          accessibilityHint={INVITE_WORDS.joinHint(inviter.name)}
          disabled={failed !== undefined && !again}
          testID="invite-join"
        />
      )}
      <DeclineButton label={INVITE_WORDS.notNow()} onPress={onLeave} style={styles.center} testID="invite-leave" />
    </View>
  );
}

/** Who a join connected: the person and the other, side by side, or the other alone until the person's own card is read. */
function Joined({ inviter, mine, photo }: InviteOpenProps & { inviter: Inviter }) {
  const { colors } = useTheme();
  useEffect(() => announce(INVITE_WORDS.joined(inviter.name), { shownIn: "live-region" }), [inviter.name]);
  return (
    <>
      <View style={styles.hero}>
        {mine === undefined ? null : <PersonDisc name={mine.name} account={mine.account} photo={mine.photo} size={DISC} />}
        <View style={mine === undefined ? null : [styles.over, { backgroundColor: colors.bg.canvas }]}>
          <PersonDisc name={inviter.name} account={inviter.account} photo={photo} size={DISC} />
        </View>
      </View>
      <Heading title={INVITE_WORDS.connected()} line={INVITE_WORDS.connectedLine(inviter.name)} />
    </>
  );
}

function JoinedActs({ phase, answering, next, settling = false, onFamily, onLeave }: InviteOpenProps & { phase: Extract<InvitePhase, { kind: "joined" }> }) {
  const fontScale = useFontScale();
  const { name } = phase.inviter;
  // every answer asks for the widest one's room, so they are equal thirds of one row or one to a row, never an uneven line
  const widest = Math.max(
    ...LABELS.map((label) => labelWidth(labelWord(label), { size: typeScale.headline.fontSize, scale: fontScale, chrome: ANSWER_CHROME })),
  );
  // one thing at a time: the question, then the Mepedia offer, then Done
  if (!phase.asking && settling) return null;
  if (!phase.asking) return next ?? <Button label={INVITE_WORDS.done()} onPress={onLeave} testID="invite-done" />;
  return (
    <View style={styles.question}>
      <View style={styles.ask}>
        <Text variant="headline" align="center" accessibilityRole="header">
          {INVITE_WORDS.know(name)}
        </Text>
        <Text variant="footnote" color="secondary" align="center">
          <Trans>Only you see this.</Trans>
        </Text>
      </View>
      {/* one row of three equal answers, or one to a row at the largest text; a tap answers, so none is lit first */}
      <EvenOptions widths={LABELS.map(() => widest)} fillRow overflow="stack" accessibilityRole="radiogroup" aria-label={INVITE_WORDS.familyGroup(name)}>
        {() =>
          LABELS.map((label) => (
            <Button
              key={label}
              variant="secondary"
              label={labelWord(label)}
              accessibilityLabel={labelChipName(label)}
              onPress={() => onFamily(label)}
              disabled={answering}
              testID={`invite-label-${label}`}
            />
          ))
        }
      </EvenOptions>
      <DeclineButton label={INVITE_WORDS.skip()} onPress={() => onFamily(undefined)} disabled={answering} style={styles.center} testID="invite-skip" />
    </View>
  );
}

/** The longest Done waits to know whether the Mepedia offer comes first. */
const SETTLE_MS = 2000;
const LARGE_TEXT = 1.4;
const DISC = 96;
/** The gap drawn round the disc in front, in the page's own colour. */
const RING = 4;
/** A button's own padding and rim, both sides. */
const ANSWER_CHROME = 36;

const styles = StyleSheet.create({
  body: { gap: 20, paddingTop: 24 },
  heading: { gap: 8 },
  hero: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
  over: { padding: RING, borderRadius: (DISC + 2 * RING) / 2, marginStart: -(RING + DISC / 8) },
  reading: { alignItems: "center", gap: 12, paddingVertical: 32 },
  actions: { gap: 8 },
  center: { alignSelf: "center" },
  question: { gap: 16 },
  ask: { gap: 4 },
});
