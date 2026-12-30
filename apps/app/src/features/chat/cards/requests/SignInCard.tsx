/**
 * SignInCard: a site wants you signed in (the lead's "credentials end to end"). Your saved
 * login is filled from your Vault without Sylo seeing it; or you type it here, on this phone and
 * never into the page, for this one sign-in; or you sign in yourself in Sylo's live browser.
 *
 *   ╭──────────────────────────────────────╮  panel 28, the needs-you beam while it waits
 *   │ Sign in to torontohydro.com?         │
 *   │ (T) Sylo needs it to get your September bill.
 *   │ ╭──────────────────────────────────╮ │
 *   │ │ (🔑) Your saved login            │ │  a sunken tray, concentric with the panel; the key on a
 *   │ │      y···@outlook.com            │ │  raised 40 disc (one tray per saved login: tap one to pick it)
 *   │ ╰──────────────────────────────────╯ │
 *   │ 🔒 Filled from your Vault. The model never sees it.
 *   │ [ Use saved login                  ] │
 *   │ [ Not now                          ] │
 *   │           Sign in yourself           │  the quiet third, only while this reply's browser is live
 *   │        Use a different login         │  the form, for a login the Vault doesn't hold
 *   ╰──────────────────────────────────────╯
 *
 *   No saved login: "No saved login for torontohydro.com." and the primary is "Type it here": the
 *   card opens in place (no navigation, the same shell) into its fields, the first one focused (you
 *   asked to type), and "Sign in" · "Cancel" (equal size; Cancel folds it back and drops what was
 *   typed). A code field's card asks for the code alone.
 *   Several saved logins: "Use this one from now on" under the answers fills the one marked and makes it this site's default login (this phone only).
 *   A sign-in made by itself names the login in its receipt ("Filled your saved login for y···@outlook.com on …"), with "Use another login": the card
 *   comes back as a list of the site's logins, and the one picked is the one the next sign-in there starts from (nothing is filled).
 *   Once a login typed here went in, or its fill failed as the page moved on: "Keep this login in your Sylo?" · "Keep it" · "Don't keep".
 *   A code field: your authenticator code for the site in its tray, "Use saved code" (Face ID once a task); and
 *   "Fill the emailed code" under the answers where your Sylo can look in your mail ("Looking in your mail…", or none came yet).
 *   A login (or code) kept for another port of the same site: "Also use this login on accounts.example.com:8443?" · "Use it here" · Not now. Nothing is
 *   allowed until you say yes. One kept for another page of the site, when none is kept for this address or its www. twin: "Use your example.com login on
 *   login.example.com?" · "Sylo asks once for each address." · "Use it here" (Face ID, the address added to the login, then filled) · Not now. Listed beside
 *   a nearer one, it says "Saved for example.com", and picking it is the same yes.
 *
 *   <SignInCard turn={turn} request={signin} at={at} answer={answer} name="Sylo" />
 *   signinDev.save('you@example.com', '••••')   // dev: opens the form and fills it (a third `true`: focuses it)
 *
 * - Secrets: the password lives in the form's state only, and is cleared the moment it's sealed (and
 *   on Cancel). A real browser task's card (`request.live`) answers through the vault's core
 *   (core/vault): the saved login after Face ID, once a task, sealed for this one sign-in; what was
 *   typed, sealed the same way and kept only on your yes. iOS password autofill is welcome here: it's
 *   your own password manager.
 * - "Sign in yourself" takes control of this reply's browser (`heavy`) and opens the live view in
 *   control; the live view answers this card `yourself` when you hand it back (builder A's view).
 * - No mascot anywhere on it: this is a consent surface.
 * - Receipts (./sign-in-receipts.ts, mark and words together), saying what was done and never what the site made of it: saved login "Filled your
 *   saved login on …" · typed "Filled in your login on …" · kept "Saved your … login to your Vault and filled it in" · yourself "You took over on …" (lock marks) ·
 *   Not now, ended and ran out (a dash: nothing was done) · a fill that didn't take says what didn't fill (the red mark).
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { placeNamed } from "@/core/browser/names";
import { announce, concentric, radius, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { RequestAnswer, SignInRequest } from "@/mock/cards/types";
import { useCoverWhileFocused } from "@/presence";
import { Button, Field, PressableScale, Text } from "@/ui";
import { hereOf, onHere, useBiometry, withheldText } from "@/ui/useBiometryName";
import { useTurnPlace } from "../../browser/live/use-place";
import { appearStyle } from "../../motion";
import { type AssistantItem, useChat } from "../../store";
import { CardShell } from "../CardShell";
import { HonestLine } from "../HonestLine";
import { type Act, Actions, CARD_PAD, CardHead, Note } from "../parts";
import type { RequestCardProps } from "../props";
import { REQUEST_ART } from "./art";
import { noLinksLine, refusedLine } from "./device-words";
import { Tile, Tray, useAsk } from "./parts";
import { type SignInOutcome, signInReceipts } from "./sign-in-receipts.ts";
import { formFields, isChosenUnseen, trayLine } from "./sign-in-tray.ts";
import { signInTitle } from "./sign-in-where.ts";
import { type SignInItem, type SignInSource, useSignInSource } from "./signin-source";

/** Dev only: open the waiting card's form and fill it (features/chat/dev/requests). */
export const signinDev = { save: (_account: string, _password: string, _focus?: boolean) => {}, yourself: () => {}, submit: () => {} };

/** The receipt an answer reads as. */
function outcomeOf(answer: RequestAnswer | undefined): SignInOutcome | null {
  if (!answer) return null;
  if (answer.outcome === "yourself") return "yourself";
  if (answer.outcome === "declined") return "declined";
  if (answer.outcome === "expired") return "expired";
  const picked = answer.picked?.[0];
  if (
    picked === "new" ||
    picked === "typed" ||
    picked === "seed" ||
    picked === "savedAuto" ||
    picked === "seedAuto" ||
    picked === "opened" ||
    picked === "failed" ||
    picked === "moved" ||
    picked === "elsewhere"
  )
    return picked;
  if (picked === "ended" || picked === "gone") return "ended";
  return "saved";
}

export function SignInCard({ turn, request, at, answer, name }: RequestCardProps<SignInRequest>) {
  useLanguageUpdates();
  const { fresh, beam } = useAsk(turn.id, request.id, at, !!answer);
  const site = request.site?.domain ?? t`the site`;
  const source = useSignInSource(turn, request);
  // "Use another login" on the receipt of a sign-in made by itself brings the card back as the list of the site's logins, until one is picked
  const [switching, setSwitching] = useState(false);
  const used = request.live ? source.used : undefined;
  const switchable = used !== undefined && used.others.length > 1;
  // a "Not now" given is a decision made: its receipt shows at once, not when the chat's turn outcome lands, and says what waits only while offline
  const outcome = switching && switchable ? null : (outcomeOf(answer) ?? (source.declined ? (source.offline ? "held" : "declined") : null));

  const receipts = signInReceipts({
    site,
    name,
    field: request.field ?? "password",
    link: request.link === true,
    ...(used?.account === undefined ? {} : { account: used.account }),
    ...(switchable ? { another: () => setSwitching(true) } : {}),
  });

  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={beam}
      glass
      accessibilityLabel={t`Sign in to ${site}? ${name} needs it to ${{ purpose: request.purpose }}.`}
    >
      {switching && used && switchable ? (
        <SwitchBody site={site} name={name} used={used} source={source} done={() => setSwitching(false)} />
      ) : source.phase === "keep" || source.phase === "keeping" ? (
        <KeepBody site={site} name={name} source={source} />
      ) : source.link ? (
        <LinkBody turn={turn} request={request} site={site} name={name} source={source} />
      ) : source.allow ? (
        <AllowBody allow={source.allow} source={source} />
      ) : (
        <SignInBody turn={turn} request={request} site={site} name={name} waiting={!answer} source={source} />
      )}
    </CardShell>
  );
}

/**
 * "Also use this login on accounts.example.com:8443?": a login (or code) your Vault keeps for another port of the same site. Only a yes allows it,
 * after Face ID, for that one address; then it fills. "Use your example.com login on login.example.com?" (`reason: "site"`): one kept for another page of
 * the site, asked once; the yes adds the address to it, then it fills, and the next sign-in there needs no question.
 */
function AllowBody({ allow, source }: { allow: NonNullable<SignInSource["allow"]>; source: SignInSource }) {
  useLanguageUpdates();
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const pick = allow.items.find((item) => item.id === chosen) ?? allow.items[0];
  const busy = source.phase === "busy";
  const what = allow.kind === "login" ? "login" : t`authenticator code`;
  const words = allowWords(allow, pick);
  return (
    <>
      <View style={styles.head}>
        <CardHead title={words.title} art={REQUEST_ART.login} line={words.sub} />
      </View>
      {allow.items.map((item) =>
        allow.items.length > 1 ? (
          <PressableScale
            key={item.id}
            onPress={() => setChosen(item.id)}
            disabled={busy}
            pressScale="pressLarge"
            accessibilityRole="radio"
            accessibilityLabel={t`Your saved ${what}, ${{ account: item.account }}`}
            accessibilityState={{ selected: item.id === pick?.id }}
          >
            <SavedTray login={item} picked={item.id === pick?.id} code={allow.kind === "code"} />
          </PressableScale>
        ) : (
          <SavedTray key={item.id} login={item} code={allow.kind === "code"} />
        ),
      )}
      {source.problem ? <Note tone="danger" text={source.problem} /> : null}
      {source.offline ? <Note text={OFFLINE_NOTE()} /> : null}
      <Actions
        primary={
          pick
            ? {
                label: t`Use it here`,
                haptic: "commit",
                busy,
                hint: words.hint,
                onPress: () => source.allowAndUse(pick.id),
              }
            : undefined
        }
        notNow={() => source.decline()}
        notNowHint={t`Allows nothing`}
      />
      <HonestLine glyph={{ ios: "lock.fill", android: "lock", web: "lock" }} text={t`Kept sealed in your Vault. The model never sees it.`} />
    </>
  );
}

/** The allowance card's words, by why it asks: another port of the site, or another page of it (asked once). */
function allowWords(allow: NonNullable<SignInSource["allow"]>, pick: SignInItem | undefined): { title: string; sub: string; hint: string } {
  const what = allow.kind === "login" ? "login" : t`authenticator code`;
  if (allow.reason !== "site") {
    return {
      title: t`Also use this ${what} on ${{ host: allow.host }}?`,
      sub: t`Your Vault keeps it for another port of ${{ site: allow.domain ?? t`this site` }}.`,
      hint: t`Allows your ${what} on ${{ host: allow.host }} alone, then fills it`,
    };
  }
  const saved = pick?.savedFor ?? allow.domain ?? t`this site`;
  return allow.kind === "login"
    ? {
        title: t`Use your ${{ saved }} login on ${{ host: allow.host }}?`,
        sub: t`Sylo asks once for each address.`,
        hint: t`Adds ${{ host: allow.host }} to this login, then fills it`,
      }
    : {
        title: t`Use your ${{ saved }} code on ${{ host: allow.host }}?`,
        sub: t`Sylo asks once for each address.`,
        hint: t`Adds ${{ host: allow.host }} to this code, then fills it`,
      };
}

/**
 * "Use another login", from the receipt of a sign-in made by itself: the site's logins, the one used marked until another is picked. A pick is remembered for
 * the next sign-in there, and nothing is filled. One saved for another page of the site says so, and its pick is the person's yes to it here: Face ID, then
 * the address is added to it (change `signin-site-asks-once`). Cancel changes nothing.
 */
function SwitchBody({
  site,
  name,
  used,
  source,
  done,
}: {
  site: string;
  name: string;
  used: NonNullable<SignInSource["used"]>;
  source: SignInSource;
  done: () => void;
}) {
  useLanguageUpdates();
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const pick = used.others.find((item) => item.id === chosen) ?? used.others.find((item) => item.id !== used.id) ?? used.others[0];
  return (
    <>
      <View style={styles.head}>
        <CardHead title={t`Use another login on ${site}?`} art={REQUEST_ART.login} />
        <Text variant="subheadline" color="secondary">
          {t`${name} will start from the one you pick the next time it signs in to ${site}.`}
        </Text>
        {pick?.savedFor === undefined ? null : (
          <Text variant="subheadline" color="secondary">
            {t`Sylo checks it’s you, then adds ${site} to this login.`}
          </Text>
        )}
      </View>
      {used.others.map((item) => (
        <PressableScale
          key={item.id}
          onPress={() => setChosen(item.id)}
          pressScale="pressLarge"
          accessibilityRole="radio"
          accessibilityLabel={
            item.id === used.id ? t`Your saved login, ${{ account: item.account }}, the one used now` : t`Your saved login, ${{ account: item.account }}`
          }
          accessibilityState={{ selected: item.id === pick?.id }}
        >
          <SavedTray login={item} picked={item.id === pick?.id} />
        </PressableScale>
      ))}
      <Actions
        primary={
          pick
            ? {
                label: t`Use this one`,
                haptic: "commit",
                hint:
                  pick.savedFor === undefined
                    ? t`Chooses this login for the next sign-in to ${site}. Nothing is filled now.`
                    : t`Checks it’s you, adds ${site} to this login and chooses it for the next sign-in there. Nothing is filled now.`,
                onPress: () => {
                  source.chooseInstead(pick.id);
                  done();
                },
              }
            : undefined
        }
        notNow={done}
        notNowLabel={t`Cancel`}
        notNowHint={t`Changes nothing`}
      />
    </>
  );
}

/** "Keep this login in your Sylo?": after a login typed here went in, or its fill failed. Only a yes keeps it, on this device's Vault. */
function KeepBody({ site, name, source }: { site: string; name: string; source: SignInSource }) {
  useLanguageUpdates();
  const keeping = source.phase === "keeping";
  return (
    <>
      <View style={styles.head}>
        <CardHead title={t`Signed in to ${site}`} art={REQUEST_ART.keep} line={t`Keep this login in your Sylo?`} />
      </View>
      <Actions
        primary={{ label: t`Keep it`, haptic: "commit", busy: keeping, hint: t`Keeps your ${site} login in your Vault`, onPress: () => source.keep(true) }}
        notNow={() => source.keep(false)}
        notNowLabel={t`Don’t keep`}
        notNowHint={t`Forgets what you typed`}
      />
      <HonestLine glyph={{ ios: "lock.fill", android: "lock", web: "lock" }} text={t`Only your devices can open it, never ${name}. The model never sees it.`} />
    </>
  );
}

/**
 * The sign-in link the site emailed: nothing to fill or type. One tap has your Sylo find it in your mail and open it in the browser, the model never
 * seeing it; or you take the browser over. Not offered on a site you never fill, where only taking over is.
 */
function LinkBody({ turn, request, site, name, source }: { turn: AssistantItem; request: SignInRequest; site: string; name: string; source: SignInSource }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const live = !!turn.browser && !turn.browser.closedAt;
  const place = useTurnPlace(turn);
  const looking = source.mail === "asking" || source.mail === "looking";
  const yourself = () => {
    useChat.getState().takeWheel(turn.id);
    router.push(`/browser?turn=${turn.id}&control=1` as Href);
  };
  const wheel = live
    ? {
        label: t`Sign in yourself`,
        haptic: "heavy" as const,
        hint: t`Takes control of ${{ placeNamed: placeNamed(place, name) }} on ${site}`,
        onPress: yourself,
      }
    : undefined;
  const words = source.mail ? t`${site} emailed a sign-in link. Your Sylo opens it from your mail.` : noLinksLine(site);
  return (
    <>
      <View style={styles.head}>
        <CardHead
          title={signInTitle(t`Open the link ${site} emailed you?`, source.where, source.refused)}
          art={REQUEST_ART.link}
          site={request.site}
          line={t`${name} needs it to ${{ purpose: request.purpose }}.`}
        />
      </View>
      <Tray accessibilityLabel={words}>
        <Tile style={styles.key}>
          <SymbolView name={{ ios: "envelope.fill", android: "mail", web: "mail" }} size={17} tintColor={colors.text.tertiary} />
        </Tile>
        <Text variant="subheadline" color="secondary" style={styles.flex}>
          {words}
        </Text>
      </Tray>
      {source.mail === "none" ? (
        <Note text={t`No link from ${site} in your mail yet. Look again, or sign in yourself.`} />
      ) : looking ? (
        <Note
          glyph={{ ios: "envelope.fill", android: "mail", web: "mail" }}
          text={t`Looking in your mail for the link ${site} sent. The model never sees it.`}
        />
      ) : null}
      {source.problem ? <Note tone="danger" text={source.problem} /> : null}
      {source.offline ? <Note text={OFFLINE_NOTE()} /> : null}
      <Actions
        primary={
          source.mail
            ? {
                label: source.mail === "none" ? t`Look in your mail again` : t`Open the emailed link`,
                haptic: "commit",
                busy: looking,
                hint: t`Your Sylo looks in your mail for the link ${site} sent and opens it. The model never sees it.`,
                onPress: source.askMail,
              }
            : undefined
        }
        extra={wheel}
        notNow={() => source.decline()}
        notNowHint={t`${name} doesn’t sign in.`}
      />
    </>
  );
}

function SignInBody({
  turn,
  request,
  site,
  name,
  waiting,
  source,
}: {
  turn: AssistantItem;
  request: SignInRequest;
  site: string;
  name: string;
  waiting: boolean;
  source: SignInSource;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [form, setForm] = useState(false);
  // the form only animates when you open it (nothing present at mount moves)
  const [opened, setOpened] = useState(false);
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  // with several saved logins, the one the tray marks (the first until you pick another)
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  // your Sylo covers its eyes while the password has the focus (shown or not)
  const cover = useCoverWhileFocused();
  const accountRef = useRef<ComponentRef<typeof TextInput>>(null);
  // the first field takes focus once the form has mounted (a focus before its native view exists is dropped)
  const focusNext = useRef(false);
  // the wheel is only offered while this reply's own browser is live (never "the newest one")
  const live = !!turn.browser && !turn.browser.closedAt;
  const place = useTurnPlace(turn);
  const isCode = source.field === "code";
  // a step that asks for the email or username alone: the form is that one field, and what is sealed is that alone
  const isUsername = source.field === "username";
  const fields = formFields(source);
  // a code field offers your authenticator codes where a password field offers your saved logins
  const saved = isCode ? source.seeds : source.saved;
  const pick = saved.find((login) => login.id === chosen) ?? saved[0];
  const fill = (id: string) => (isCode ? source.fillSeed(id) : source.useSaved(id));

  const open = () => {
    // you asked to type: the first field takes the keyboard as the form opens (Chat keeps it in view)
    focusNext.current = true;
    setOpened(true);
    setForm(true);
  };
  const cancel = () => {
    // what was typed doesn't outlive the form
    setAccount("");
    setPassword("");
    setShown(false);
    setForm(false);
  };
  const codeFilled = source.parts === undefined ? password.trim().length > 0 : password.trim().length === source.parts;
  const filled = isCode ? codeFilled : isUsername ? account.trim().length > 0 : password.length > 0 && (!source.username || account.trim().length > 0);
  const send = () => {
    if (!filled) {
      announce(
        isCode
          ? t`Type the code first.`
          : (isUsername || source.username) && !account.trim()
            ? t`Type your email or username first.`
            : t`Type your password first.`,
      );
      return;
    }
    // sealed for this one sign-in, then gone from here: the card's state never keeps it
    source.submit(isCode ? { code: password.trim() } : isUsername ? { username: account.trim() } : { username: account.trim(), password });
    setAccount("");
    setPassword("");
    setShown(false);
  };
  const yourself = () => {
    useChat.getState().takeWheel(turn.id);
    router.push(`/browser?turn=${turn.id}&control=1` as Href);
  };

  useEffect(() => {
    if (!__DEV__ || !waiting) return;
    signinDev.save = (a, p, focus) => {
      focusNext.current = !!focus;
      setOpened(true);
      setForm(true);
      setAccount(a);
      setPassword(p);
    };
    return () => {
      signinDev.save = () => {};
    };
  }, [waiting]);
  useEffect(() => {
    if (!__DEV__ || !waiting) return;
    // "Sign in yourself", pressed (only where the card offers it: a live browser); and the form's Sign in
    signinDev.yourself = () => live && yourself();
    signinDev.submit = () => send();
    return () => {
      signinDev.yourself = () => {};
      signinDev.submit = () => {};
    };
  });
  // as the form opens, not on every render: with no dependencies any render inside the 250 ms (a keystroke, a store write) cleared the timer, and the
  // field never took the keyboard
  useEffect(() => {
    if (!form || !focusNext.current) return;
    focusNext.current = false;
    const t = setTimeout(() => (fields.account ? accountRef : passwordRef).current?.focus(), 250);
    return () => clearTimeout(t);
  }, [form]); // eslint-disable-line react-hooks/exhaustive-deps
  // a sign-in that went out closes the form: what was typed is already gone
  useEffect(() => {
    if (source.phase === "busy") setForm(false);
  }, [source.phase]);

  const busy = source.phase === "busy";
  // the spinner is on the button the answer was given with: the form's Sign in for what was typed (its fields gone, being sealed), else the
  // primary (a saved login or code, or Face ID up for one), and never on a button that was not pressed
  const sending = busy && source.pressed === "typed";
  const wheel = live
    ? {
        label: t`Sign in yourself`,
        haptic: "heavy" as const,
        hint: t`Takes control of ${{ placeNamed: placeNamed(place, name) }} on ${site}`,
        onPress: yourself,
      }
    : undefined;
  const bio = useBiometry();
  const chosenUnseen = isChosenUnseen(source, saved.length);
  const withheld = chosenUnseen ? undefined : source.withheld ? withheldText(source.withheld, bio) : source.refused ? refusedLine() : undefined;
  const trayWords = trayLine({ isCode, isUsername, site, chosenUnseen, why: withheld });

  // the quieter ways, side by side under the answers (../parts Actions): one saved login of several from now on, another login typed here, the emailed code
  const ways: Act[] = busy
    ? []
    : [
        ...(!isCode && saved.length > 1 && pick
          ? [
              {
                label: t`Use this one from now on`,
                haptic: "select" as const,
                hint: t`Fills this login now, and ${name} starts from it every time it signs in to ${site} ${{ where: onHere(hereOf()) }}`,
                onPress: () => source.useSaved(pick.id, { fromNowOn: true }),
              },
            ]
          : []),
        ...(saved.length > 0 && source.form
          ? [{ label: isCode ? t`Type the code instead` : t`Use a different login`, haptic: "select" as const, onPress: open }]
          : []),
        ...(source.mail
          ? [
              {
                label: source.mail === "none" ? t`Look in your mail again` : t`Fill the emailed code`,
                haptic: "select" as const,
                busy: source.mail === "asking" || source.mail === "looking",
                hint: t`Your Sylo looks in your mail for the code ${site} sent, and fills it. The model never sees it.`,
                onPress: source.askMail,
              },
            ]
          : []),
      ];
  return (
    <>
      <View style={styles.head}>
        <CardHead
          title={signInTitle(
            isCode ? t`A code for ${site}?` : isUsername ? t`${site} asks for your email or username first.` : t`Sign in to ${site}?`,
            source.where,
            source.refused,
          )}
          art={isCode ? REQUEST_ART.code : REQUEST_ART.login}
          site={request.site}
          line={t`${name} needs it to ${{ purpose: request.purpose }}.`}
        />
      </View>

      {form || sending ? (
        <Animated.View style={[styles.form, opened ? appearStyle(reduced, 0) : null]}>
          {sending ? null : (
            <>
              {fields.account ? (
                <Field
                  corner={concentric(radius.panel, CARD_PAD)}
                  ref={accountRef}
                  label={t`Email or username`}
                  value={account}
                  onChangeText={setAccount}
                  textContentType="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  returnKeyType={isUsername ? "go" : "next"}
                  submitBehavior="submit"
                  onSubmitEditing={isUsername ? send : () => passwordRef.current?.focus()}
                />
              ) : null}
              {fields.password ? (
                <Field
                  corner={concentric(radius.panel, CARD_PAD)}
                  ref={passwordRef}
                  label={isCode ? t({ message: "Code", context: "a one-time code you were sent" }) : t`Password`}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry={!shown}
                  {...cover}
                  textContentType={isCode ? "oneTimeCode" : "password"}
                  autoComplete={isCode ? "one-time-code" : "current-password"}
                  keyboardType={isCode ? "number-pad" : "default"}
                  {...(isCode && source.parts !== undefined ? { maxLength: source.parts } : {})}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  returnKeyType="go"
                  onSubmitEditing={send}
                  trailing={
                    <PressableScale
                      onPress={() => setShown((s) => !s)}
                      haptic="select"
                      pressScale="pressSmall"
                      accessibilityRole="button"
                      accessibilityLabel={shown ? `Hide ${isCode ? "code" : "password"}` : `Show ${isCode ? "code" : "password"}`}
                      style={styles.show}
                    >
                      <Text variant="subheadline" style={{ color: colors.accent.text, fontWeight: "600" }}>
                        {shown ? t`Hide` : t`Show`}
                      </Text>
                    </PressableScale>
                  }
                />
              ) : null}
            </>
          )}
          <View style={styles.actions}>
            <Button
              size="card"
              label={fields.submit}
              onPress={send}
              haptic="commit"
              loading={sending}
              dimmed={!filled && !sending}
              accessibilityHint={isUsername ? t`Sends what you typed to ${site}` : t`Signs in to ${site} with what you typed`}
            />
            {/* a step smaller than the act, no haptic: folding the form back changes nothing */}
            <Button
              variant="secondary"
              size="card"
              label={t`Cancel`}
              onPress={cancel}
              haptic={null}
              disabled={sending}
              accessibilityHint={t`Folds the form away and forgets what you typed`}
            />
          </View>
          {sending ? null : (
            <HonestLine
              glyph={{ ios: "lock.fill", android: "lock", web: "lock" }}
              text={t`Typed only ${{ where: onHere(hereOf()) }}, for this sign-in to ${site}. The model never sees it.`}
            />
          )}
        </Animated.View>
      ) : (
        <>
          {saved.length === 1 && pick ? (
            <SavedTray login={pick} code={isCode} />
          ) : saved.length > 1 ? (
            saved.map((login) => (
              <PressableScale
                key={login.id}
                onPress={() => setChosen(login.id)}
                disabled={busy}
                pressScale="pressLarge"
                accessibilityRole="radio"
                accessibilityLabel={t`Your saved login, ${{ account: login.account }}`}
                accessibilityState={{ selected: login.id === pick?.id }}
              >
                <SavedTray login={login} picked={login.id === pick?.id} code={isCode} />
              </PressableScale>
            ))
          ) : (
            <Tray accessibilityLabel={trayWords}>
              <Tile style={styles.key}>
                <SymbolView
                  name={isCode ? { ios: "number", android: "pin", web: "pin" } : { ios: "key.slash", android: "key_off", web: "key_off" }}
                  size={17}
                  tintColor={colors.text.tertiary}
                />
              </Tile>
              <Text variant="subheadline" color="secondary" style={styles.flex}>
                {trayWords}
              </Text>
            </Tray>
          )}
          {source.mail && source.mail !== "ready" ? <MailNote state={source.mail} site={site} /> : null}
          {source.problem ? <Note tone="danger" text={source.problem} /> : null}
          {source.offline ? <Note text={OFFLINE_NOTE()} /> : null}
          <Actions
            primary={
              saved.length > 0 && pick
                ? {
                    label: isCode ? t`Use saved code` : t`Use saved login`,
                    haptic: "commit",
                    busy,
                    hint: isCode ? t`Fills your authenticator code on ${site}` : t`Signs in to ${site} with your Vault login`,
                    onPress: () => fill(pick.id),
                  }
                : chosenUnseen
                  ? {
                      label: isCode ? t`Use saved code` : t`Use saved login`,
                      busy,
                      hint: t`Your answer is on its way`,
                      onPress: () => undefined,
                    }
                  : source.form
                    ? {
                        label: isCode ? t`Type the code` : t`Type it here`,
                        haptic: "commit",
                        busy,
                        hint: t`Opens a form to type it ${{ where: onHere(hereOf()) }}, never into the page`,
                        onPress: open,
                      }
                    : undefined
            }
            extra={wheel}
            ways={ways}
            notNow={() => source.decline()}
            notNowHint={t`${name} doesn’t sign in.`}
          />
          {saved.length > 0 ? (
            <HonestLine glyph={{ ios: "lock.fill", android: "lock", web: "lock" }} text={t`Filled from your Vault. The model never sees it.`} />
          ) : null}
        </>
      )}
    </>
  );
}

/** Under a card whose answer is given and waiting for the connection: grey, and gone the moment the connection is back. */
const OFFLINE_NOTE = () => t`You’re offline. This goes through when you’re back.`;

/** Where "Fill the emailed code" stands, said under the tray: asked, your Sylo looking, or no code in your mail yet. */
function MailNote({ state, site }: { state: "asking" | "looking" | "none"; site: string }) {
  return state === "none" ? (
    <Note text={t`No code from ${site} in your mail yet. Look again, or type it.`} />
  ) : (
    <Note glyph={{ ios: "envelope.fill", android: "mail", web: "mail" }} text={t`Looking in your mail for the code ${site} sent. The model never sees it.`} />
  );
}

/** A saved login in its tray: the key on its raised disc, what you call it, its account (masked); a check on the one picked of several. */
function SavedTray({ login, picked, code }: { login: { account: string; title?: string; savedFor?: string }; picked?: boolean; code?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const what = code ? t`authenticator code` : "login";
  return (
    <Tray accessibilityLabel={picked === undefined ? t`Your saved ${what}, ${{ account: login.account }}` : undefined}>
      <Tile style={styles.key}>
        <SymbolView
          name={code ? { ios: "lock.rotation", android: "pin", web: "pin" } : { ios: "key.fill", android: "key", web: "key" }}
          size={17}
          tintColor={colors.text.primary}
        />
      </Tile>
      <View style={styles.flex}>
        <Text variant="subheadline.strong">{login.title ?? (code ? t`Your authenticator code` : t`Your saved login`)}</Text>
        <Text variant="footnote" color="secondary" style={styles.tabular}>
          {login.account}
        </Text>
        {login.savedFor === undefined ? null : (
          <Text variant="footnote" color="secondary">
            {t`Saved for ${{ host: login.savedFor }}`}
          </Text>
        )}
      </View>
      {picked ? (
        <SymbolView name={{ ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" }} size={20} tintColor={colors.accent.solid} />
      ) : null}
    </Tray>
  );
}

const styles = StyleSheet.create({
  head: { gap: 4 },
  flex: { flex: 1, minWidth: 0, gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
  // the disc scale's 40: the height of the two lines beside it (20 + 2 + 18)
  key: { width: 40, height: 40, borderRadius: 20 },
  form: { gap: 12 },
  actions: { gap: 8, marginTop: 2 },
  // the Show toggle keeps a 44 pt target inside the field's row
  show: { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "center", marginEnd: -6 },
});
