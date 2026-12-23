/**
 * One thing in your Vault: a card or a login (Settings → Wallet or Logins → it).
 *
 *   card                                         login
 *   ┌ the card, whole: tilt and glare ┐          (T) torontohydro.com
 *   Number      ···· 4242   Show  Copy           Saved Mar 2
 *   Expires                      08/28           Account            y···@outlook.com
 *   Nickname                    Travel           Password  ••••••••••         Show
 *   Security code             Not kept           Last used                     Sep 3
 *   Last used                    Sep 16          Toronto Hydro bill
 *   Maya’s passport renewal
 *   🔒 Filled from your Vault. The model never sees it.
 *   [ Hold to delete ]
 *
 * - Show asks it's you (Face ID on a phone, Touch ID or Windows Hello in a browser), then the Vault hands the secret back for 15 s (30 s
 *   with VoiceOver); a card's number appears on the card too. A login's password is shown only, never
 *   copied; a card's Copy asks first as well when it's hidden, and the clipboard is cleared after a
 *   minute (useSecret, clipboard.ts).
 * - A login has "When your Sylo signs in" (Ask me first, On its own; ./fills.ts, ./FillsSwitch), showing its own word or what the account's level gives. A
 *   change asks the passkey (Face ID, Touch ID, the passcode, WebAuthn) first and writes only after it passes; a device that cannot confirm shows it read-only.
 *   A store build has no such row.
 * - The security code is never kept (the chat's CvcRequest: asked for once, erased once used).
 * - Edit opens the same form as Add (a login's account and password; a card's expiry and nickname, with its number and name typed again).
 * - Delete is a hold (HoldToConfirm, a fixed rule); the list then offers Undo.
 * - Rows below a line that appears (a failed check) make room on `settle`, never in one frame.
 *
 * Dev: /settings/vault/<id> (visa-4242 · mc-5100 · amex-1005 · hydro · aircanada · clearly · homestars
 * · dropbox) · ?reveal=1 (shown, the check stubbed) · ?autoplay=reveal|copy|fail|delete|tilt (&delay=<ms>)
 * · &rm=1 · &y=end.
 */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router, Stack, useIsFocused, useLocalSearchParams, useNavigation } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { noPaint } from "@/core/ui/no-paint";
import { layout } from "@/design";
import { HoldToConfirm, holdDev } from "@/features/chat/approval/HoldToConfirm";
import { cardName } from "@/features/chat/cards/requests/parts";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { SettingsPage } from "@/features/settings/parts";
import { useListMotion } from "@/features/things/motion";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { useBiometryName } from "@/ui/useBiometryName";
import { billingKey } from "./billing";
import { CardFace, tiltDev } from "./CardFace";
import { CLEAR_AFTER_MS } from "./clipboard";
import { useCodesUnlock } from "./codes-unlock";
import { FillsSwitch } from "./FillsSwitch";
import { changeFills, laterLine, readOnlyLine, resolved } from "./fills";
import { cardSummary, groupNumber, savedLine, signInWords, when } from "./format";
import { ClaimNote, CodeRow, CodesPrompt, FactRow, LinkRow, SecretRow, VaultGroup } from "./parts";
import { canConfirmWithPasskey } from "./passkey";
import { SiteIcon } from "./SiteIcon";
import { type Revealed, useVault, useVaultEntry } from "./store";
import type { LoginFills, VaultCardEntry, VaultLogin } from "./types";
import { CODES_LOCK, unlockLine } from "./useCode";
import { secretWord, useSecret } from "./useSecret";

const prototypeLine = (): string => t`Prototype: nothing is encrypted yet.`;
/** The prototype's line, in the sample story alone: a signed-in build's logins are sealed. */
const useFooter = () => useVault((s) => (s.source === "sample" ? prototypeLine() : undefined));
const CARD_MAX = 360;

type Dev = { reveal?: string; autoplay?: string; delay?: string };

export function VaultItemScreen() {
  const params = useLocalSearchParams<{ id: string; reveal?: string; autoplay?: string; rm?: string; delay?: string }>();
  useDevReduceMotion(params.rm);
  const entry = useVaultEntry(params.id);
  const dev: Dev = __DEV__ ? { reveal: params.reveal, autoplay: params.autoplay, delay: params.delay } : {};
  if (!entry) return <Gone />;
  return entry.kind === "card" ? <CardItem key={entry.id} card={entry} dev={dev} /> : <LoginItem key={entry.id} login={entry} dev={dev} />;
}

/** The page, its toast and the hold, for both kinds. */
function ItemPage({
  title,
  id,
  kind,
  what,
  dev,
  children,
  toast,
  onToastDone,
}: {
  title: string;
  id: string;
  kind: "card" | "login";
  what: string;
  dev: Dev;
  children: ReactNode;
  toast: string | null;
  onToastDone: () => void;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { settle } = useListMotion();
  const navigation = useNavigation();
  const footer = useFooter();
  const remove = () => {
    useVault.getState().remove(id);
    // back to the list this page was opened from, where Undo waits: Settings' Wallet or Logins (pages on
    // the phone, tabs on the web); opened straight from a link, that list replaces it
    const routes = navigation.getState()?.routes ?? [];
    const below = routes[routes.length - 2]?.name;
    if (below === "wallet" || below === "logins") router.back();
    else router.dismissTo((kind === "card" ? "/settings/wallet" : "/settings/logins") as Href);
  };
  useEffect(() => {
    if (!__DEV__ || dev.autoplay !== "delete") return;
    const t = setTimeout(() => holdDev.hold(), Number(dev.delay) || 1600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={styles.fill}>
      <Stack.Screen options={{ title }} />
      <SettingsPage title={title} footer={footer}>
        {children}
        <Animated.View layout={settle}>
          <VaultGroup>
            <LinkRow
              title={kind === "card" ? t`Edit card` : t`Edit login`}
              onPress={() =>
                router.push({ pathname: kind === "card" ? "/settings/vault/add-card" : "/settings/vault/add-login", params: { edit: id } } as Href)
              }
            />
          </VaultGroup>
        </Animated.View>
        <Animated.View layout={settle} style={styles.end}>
          <ClaimNote />
          <View style={styles.delete}>
            <HoldToConfirm
              label={t`Hold to delete`}
              action={t`Delete ${what}`}
              hint={t`Hold until it fills. You can undo it on the page you come back to.`}
              onConfirm={remove}
            />
          </View>
        </Animated.View>
      </SettingsPage>
      <Toast
        message={toast}
        onDone={onToastDone}
        bottom={insets.bottom + 16}
        symbol={{ ios: "doc.on.doc", android: "content_copy", web: "content_copy" }}
        life={__DEV__ && dev.autoplay === "copy" ? 20_000 : undefined}
      />
    </View>
  );
}

// the web can't promise the clear (a page can't write the clipboard while another tab is in front); the phone's own clear is certain
const copiedLine = (what: string) => {
  const word = secretWord(what);
  const minutes = Math.round(CLEAR_AFTER_MS / 60_000);
  return Platform.OS === "web" ? t`${word} copied.` : t`${word} copied. Clears in ${minutes} minute.`;
};

function CardItem({ card, dev }: { card: VaultCardEntry; dev: Dev }) {
  useLanguageUpdates();
  const now = useNow();
  const { width: winW } = useWindowDimensions();
  const [toast, setToast] = useState<string | null>(null);
  const mock = useMock(dev);
  const name = cardName(card);
  const reason = t`Show your ${name} number`;
  const billingReason = t`Show your ${name} billing address`;
  // a signed-in build's card is shown from the card store behind its own check; its number may be copied after that check (a login's password never)
  const revealCard = useVault((s) => s.revealCard);
  const reveal = revealCard ? () => revealCard(card.id, reason) : undefined;
  const secret = useSecret(card.id, { what: "Card number", reason, mock, reveal, copyable: true });
  useDevScript(dev, secret, () => setToast(copiedLine("Card number")));
  // the billing address is opened with the card, behind the same check, and read out for its own moment
  const revealBilling = useVault((s) => s.revealBilling);
  const billing = useSecret(billingKey(card.id), {
    what: "Billing address",
    reason: billingReason,
    mock,
    reveal: () => revealBilling(card.id, billingReason),
  });
  const width = Math.min(winW - layout.gutter.compact * 2, CARD_MAX);
  const { settle } = useListMotion();
  const shown = secret.phase === "shown" && !!secret.value;
  const heroName = cardSummary(name, card.nickname, card.expires);
  return (
    <ItemPage title={cardName(card)} id={card.id} kind="card" what={cardName(card)} dev={dev} toast={toast} onToastDone={() => setToast(null)}>
      <View style={styles.hero} {...noPaint} accessible accessibilityLabel={heroName}>
        <CardFace card={card} width={width} tilt number={shown ? groupNumber(secret.value!, card.brand) : null} />
      </View>
      <VaultGroup>
        <SecretRow
          label={t`Number`}
          masked={`···· ${card.last4}`}
          secret={secret}
          format={(v) => groupNumber(v, card.brand)}
          onCopied={() => setToast(copiedLine("Card number"))}
        />
        <FactRow label={t`Expires`} value={card.expires} />
        {card.nickname ? <FactRow label={t`Nickname`} value={card.nickname} /> : null}
        <SecretRow label={t`Billing address`} masked={t`Hidden`} secret={billing} mono={false} />
        <FactRow label={t`Security code`} value={t`Not kept`} line={t`Sylo never keeps it. A site that asks gets it from you, once.`} />
      </VaultGroup>
      <Animated.View layout={settle}>
        <VaultGroup>
          <FactRow label={t`Last used`} value={card.lastUsed ? when(card.lastUsed.at, now, true) : t`Not yet`} line={card.lastUsed?.errand} />
        </VaultGroup>
      </Animated.View>
    </ItemPage>
  );
}

function LoginItem({ login, dev }: { login: VaultLogin; dev: Dev }) {
  useLanguageUpdates();
  const now = useNow();
  const [toast, setToast] = useState<string | null>(null);
  const mock = useMock(dev);
  const site = login.site.domain;
  const reason = t`Show your ${site} password`;
  // dev: a scripted check passes or fails without the system's sheet (a script can't answer it)
  const reveal = async (): Promise<Revealed> => {
    if (mock === false) {
      await new Promise((r) => setTimeout(r, 650));
      return { ok: false, reason: "failed" };
    }
    return useVault.getState().revealLogin(login.id, reason);
  };
  const secret = useSecret(login.id, { what: "Password", reason, reveal });
  // its 2FA authenticator, when it was kept with this login
  const codes = useVault((s) => s.codes).filter((code) => code.login === login.id);
  const focused = useIsFocused();
  // the same one check as the Codes tab's (rule 229), asked only by its Show, as this page is opened for the login's other parts too
  const domain = login.site.domain;
  const codesUnlock = useCodesUnlock(CODES_LOCK, focused && codes.length > 0, t`Show your ${domain} code`, false);
  const bio = useBiometryName();
  useDevScript(dev, secret, () => setToast(copiedLine("Password")));
  const { settle } = useListMotion();
  // why the last change of who answers a sign-in was not made, said once under it
  const [said, setSaid] = useState<string | null>(null);
  return (
    <ItemPage title={site} id={login.id} kind="login" what={t`your ${site} login`} dev={dev} toast={toast} onToastDone={() => setToast(null)}>
      <View style={styles.siteLine}>
        <SiteIcon domain={site} size={32} />
        <Text variant="footnote" color="tertiary" style={styles.flex}>
          {savedLine(login.savedAt, now)}
        </Text>
      </View>
      <VaultGroup>
        <FactRow label={t`Account`} value={login.account} />
        {login.method || login.hasPassword === false ? <FactRow label={t`Signs in with`} value={signInWords(login)} /> : null}
        {login.hasPassword === false ? null : <SecretRow label={t`Password`} masked="••••••••••" secret={secret} />}
      </VaultGroup>
      {codes.length > 0 ? (
        <VaultGroup title={t`Authenticator code`}>
          {codes.map((code) => (
            <CodeRow key={code.id} code={code} open={codesUnlock.phase === "open"} onRemove={() => void useVault.getState().removeCode(code.id)} />
          ))}
          <CodesPrompt
            compact
            phase={codesUnlock.phase}
            line={unlockLine(codesUnlock.refused, bio)}
            onUnlock={() => void codesUnlock.unlock()}
            onLock={() => codesUnlock.lock()}
          />
        </VaultGroup>
      ) : null}
      <FillsSection login={login} onSaid={setSaid} />
      {said ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.said}>
          {said}
        </Text>
      ) : null}
      <Animated.View layout={settle}>
        <VaultGroup>
          <FactRow label={t`Last used`} value={login.lastUsed ? when(login.lastUsed.at, now, true) : t`Not yet`} line={login.lastUsed?.errand} />
        </VaultGroup>
      </Animated.View>
    </ItemPage>
  );
}

/**
 * "When your Sylo signs in" on a saved login: its own word, else what the account's level gives. A press asks the passkey, writes only after it passes
 * and shows the new value once it is kept; a device that cannot confirm shows it read-only.
 */
function FillsSection({ login, onSaid }: { login: VaultLogin; onSaid: (words: string | null) => void }) {
  useLanguageUpdates();
  const check = useBiometryName();
  const [canConfirm, setCanConfirm] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    canConfirmWithPasskey()
      .then((can) => alive && setCanConfirm(can))
      .catch(() => alive && setCanConfirm(false));
    return () => {
      alive = false;
    };
  }, []);
  const { settle } = useListMotion();
  const value = resolved(login.fills);
  const choose = async (next: LoginFills) => {
    if (busy || next === value) return;
    setBusy(true);
    onSaid(null);
    const changed = await changeFills(login.id, login.site.domain, next);
    setBusy(false);
    // the store's login now says it: nothing is drawn as changed before the Vault kept it
    if (!changed.ok) onSaid(changed.message);
  };
  return (
    <Animated.View layout={settle}>
      <FillsSwitch
        value={value}
        onChange={(next) => void choose(next)}
        note={canConfirm === false ? readOnlyLine() : laterLine(check)}
        readOnly={canConfirm !== true}
        busy={busy}
      />
    </Animated.View>
  );
}

/** Dev: `?reveal=1` or a scripted reveal stubs the system's check (a script can't answer the sheet). */
function useMock(dev: Dev): boolean | undefined {
  if (!__DEV__) return undefined;
  if (dev.reveal === "1" || dev.autoplay === "reveal" || dev.autoplay === "copy") return true;
  if (dev.autoplay === "fail") return false;
  return undefined;
}

function useDevScript(dev: Dev, secret: ReturnType<typeof useSecret>, onCopied: () => void) {
  const latest = useRef(secret);
  const copied = useRef(onCopied);
  useEffect(() => {
    latest.current = secret;
    copied.current = onCopied;
  });
  useEffect(() => {
    if (!__DEV__) return;
    const ts: ReturnType<typeof setTimeout>[] = [];
    // `&delay=<ms>`: start a script later (a film starts recording once the page is up)
    const at = Number(dev.delay) || 1400;
    if (dev.reveal === "1") ts.push(setTimeout(() => void latest.current.show(), 300));
    if (dev.autoplay === "reveal" || dev.autoplay === "fail") ts.push(setTimeout(() => void latest.current.show(), at));
    // a scripted finger round the card (the tilt and the glare, for a film)
    if (dev.autoplay === "tilt") ts.push(setTimeout(() => tiltDev.play(), at));
    if (dev.autoplay === "copy")
      ts.push(
        setTimeout(() => {
          void latest.current.copy().then((ok) => ok && copied.current());
        }, at),
      );
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Opened for something that isn't in the Vault anymore (deleted, or a stale link). */
function Gone() {
  useLanguageUpdates();
  const footer = useFooter();
  return (
    <SettingsPage title={t`Vault`} footer={footer}>
      <View style={styles.gone}>
        <Text variant="headline" align="center">
          <Trans>This isn’t in your Vault anymore</Trans>
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          <Trans>It may have been deleted. Your other logins and cards are in the Vault.</Trans>
        </Text>
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hero: { alignItems: "center", paddingTop: BLOCK_AIR, paddingBottom: 4 },
  siteLine: { flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 4, marginTop: BLOCK_AIR },
  flex: { flex: 1, minWidth: 0 },
  said: { marginHorizontal: 16, marginTop: 8 },
  end: { marginTop: 20 },
  delete: { marginTop: 20 },
  gone: { gap: 6, paddingTop: 32, paddingHorizontal: 24 },
});
