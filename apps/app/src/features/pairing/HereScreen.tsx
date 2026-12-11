/**
 * Here: the first screen of a computer or a browser with no Sylo on it yet. It shows its own QR at once, for a phone that has Sylo to scan
 * ("Scan with your phone to add this Mac"), the code small under it, and one way out for anyone who has no phone to scan with or no Sylo
 * yet ("New to Sylo? Continue with email"). A computer joining the account is a device (`device`); a browser logging in through a phone
 * (`login`) holds no keys and has no email of its own. The pairing's own hooks hold everything shown (src/core/pairing/use-pairing.ts and
 * use-browser-join.ts); this page decides nothing.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { openPage } from "@/core/links/open-url";
import { typeScale } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import type { GetAppLinks } from "./get-app";
import { PairActions, PairShell } from "./PairShell";
import { HERE, PAIR } from "./pair-words";
import { CodeShown, DoneMark, Waiting } from "./parts";

/** What the page shows of a pairing: the join's and the browser's snapshots both fit. */
export interface HereView {
  readonly step: string;
  readonly code?: string | undefined;
  readonly link?: string | undefined;
  readonly ended?: { readonly line: string } | undefined;
  readonly isAvailable: boolean;
}

export interface HereScreenProps {
  readonly kind: "device" | "login";
  readonly view: HereView;
  /** "Mac", "PC" or "computer", for a device. */
  readonly noun: string;
  readonly onRetry: () => void;
  /** The way back, where there is one. */
  readonly onBack?: (() => void) | undefined;
  /** The way out to email; none for a browser's login, which has none. */
  readonly onEmail?: (() => void) | undefined;
  /** What the login this browser had just ended says, as core/companion/login-words.ts has it. */
  readonly notice?: string | undefined;
  /** A browser's login: where someone with no Sylo on a phone goes to get it (src/features/pairing/get-app.ts). */
  readonly getApp?: GetAppLinks | undefined;
}

/** Under a browser's code: the way on for someone with no Sylo yet, or no phone to hand. Two plain buttons that open the download pages. */
function GetApp({ links }: { readonly links: GetAppLinks }) {
  const { phone, computer } = links;
  return (
    <PairActions>
      <Text variant="footnote" color="secondary" align="center">
        {HERE.login.noApp}
      </Text>
      {phone === undefined ? null : <Button label={HERE.login.getPhone} variant="secondary" onPress={() => void openPage(phone)} />}
      {computer === undefined ? null : <Button label={HERE.login.getComputer} variant="secondary" onPress={() => void openPage(computer)} />}
    </PairActions>
  );
}

/** A QR a camera reads at arm's length, with the code still in view. */
const QR_SIZE = 232;

export function HereScreen({ kind, view, noun, onRetry, onBack, onEmail, notice, getApp }: HereScreenProps) {
  useLanguageUpdates();
  const login = kind === "login";
  // a device has the email; a browser has none of its own, so its way out is to get the app
  const email = onEmail ? (
    <Button label={HERE.email} variant="ghost" onPress={onEmail} />
  ) : login && getApp !== undefined ? (
    <GetApp links={getApp} />
  ) : undefined;
  if (!view.isAvailable) {
    return <PairShell title={login ? HERE.login.cannot : HERE.cannot} onBack={onBack} footer={email} />;
  }
  if (view.step === "ended") {
    return (
      <PairShell
        onBack={onBack}
        title={login ? HERE.login.notIn : HERE.notAdded}
        line={view.ended?.line ?? ""}
        footer={
          <PairActions>
            <Button label={PAIR.tryAgain} onPress={onRetry} />
            {email}
          </PairActions>
        }
      />
    );
  }
  if (view.step === "waiting") {
    return (
      <PairShell centered>
        <Waiting line={HERE.approve} />
      </PairShell>
    );
  }
  if (view.step === "finding") {
    return (
      <PairShell centered>
        <Waiting line={PAIR.checking} />
      </PairShell>
    );
  }
  if (view.step === "joining") {
    return (
      <PairShell centered>
        <Waiting line={login ? HERE.login.adding : HERE.adding(noun)} />
      </PairShell>
    );
  }
  if (view.step === "joined") {
    return (
      <PairShell centered title={login ? HERE.login.done : HERE.joined}>
        <DoneMark />
      </PairShell>
    );
  }
  if (view.step === "showing" && view.code !== undefined) {
    const qr = view.link !== undefined;
    const title = login ? (qr ? HERE.login.qr : HERE.login.code) : qr ? HERE.qr(noun) : HERE.code(noun);
    return (
      <PairShell title={title} onBack={onBack} {...(qr ? {} : { line: HERE.codeLine })} {...(notice ? { line: notice } : {})} footer={email}>
        <CodeShown code={view.code} {...(view.link ? { link: view.link, size: QR_SIZE } : {})} />
      </PairShell>
    );
  }
  // making the first code: the page is already its own shape, so nothing jumps when the QR arrives. A browser's login shows its QR (where
  // the build has a link host, as staging and production do): the wait holds the QR's room, so on a wide window, where the page is centred,
  // the ways to get the app under it don't drop as the code comes
  return (
    <PairShell onBack={onBack} footer={email}>
      <View accessible accessibilityLabel={t`Getting a code`} accessibilityLiveRegion="polite" style={login ? styles.qrRoom : undefined}>
        <Waiting line="" />
      </View>
    </PairShell>
  );
}

const styles = StyleSheet.create({
  // CodeShown with its QR: its padding, the QR's tile and the code's line under it
  qrRoom: { minHeight: 8 * 2 + QR_SIZE + 14 * 2 + 16 + typeScale["mono.code"].lineHeight, justifyContent: "center" },
});
