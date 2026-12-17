/**
 * What an invite link opens in a build without people, and what a group's link (`/g`) opens in every build (the people spec's rule 21; a
 * person's invite in a build with people is ./InviteOpenScreen.tsx): invites (or groups) are coming, what the link read as
 * when it carried one, and "Paste an invite link", which the person starts, so nothing is read from the clipboard behind their back. A field
 * takes a paste by hand too. Invites can't be redeemed yet, so nothing here sends anything: the pasted link lives in this screen's state
 * alone and goes with it. What the opened link read as is taken once as the screen opens (invite-link.ts), and again for each link that opens
 * while the screen is on top, since the router keeps this screen then rather than opening another; the routes are src/app/i.tsx and g.tsx.
 *
 * The paste reads the clipboard when the person presses it, so on iOS 16 and later the system asks "Allow Paste" first (the design's section 5
 * records why this isn't UIPasteControl, which asks nothing: its label is the system's own "Paste" and its height is fixed, so it can't say
 * "Paste an invite link" or follow the largest text).
 *
 *   Invites are coming
 *   Soon a link like this connects your Sylo with someone else's. …
 *   [ https://link.sylo.im/i#…            ]
 *   This is an invite link. It opens once invites are here, so keep it until then.
 *   [ Paste an invite link ]
 *     Not now
 */
import { t } from "@lingui/core/macro";
import * as Clipboard from "expo-clipboard";
import { type Href, router, useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { buildSettings } from "@/core/config/build-settings";
import { PairShell } from "@/features/pairing/PairShell";
import { useLanguageUpdates } from "@/i18n/updates";
import { RELEASE } from "@/release";
import { BrandHeading } from "../../ui/BrandHeading";
import { Button, DeclineButton } from "../../ui/Button";
import { Field } from "../../ui/Field";
import { leaveSheet } from "../../ui/leave-sheet";
import { Text } from "../../ui/Text";
import { InviteOpenScreen } from "./InviteOpenScreen";
import { INVITE_ROUTES, type InviteReading, onOpenedInvite, readInviteHere, takeOpenedInvite } from "./invite-link";

/** Which link opened the screen: a person's invite, or a group's. */
export type InviteKind = "person" | "group";

export interface InviteLinkViewProps {
  readonly kind: InviteKind;
  /** What the opened or pasted link read as; none before there is one. */
  readonly reading: InviteReading | undefined;
  readonly typed: string;
  /** The clipboard held no text when the person asked to paste. */
  readonly nothingToPaste: boolean;
  readonly onType: (text: string) => void;
  readonly onPaste: () => void;
  readonly onLeave: () => void;
}

/** The line that says what a link read as (rule 23's refusals, in the person's words). */
export function readingLine(reading: InviteReading): string {
  switch (reading) {
    case "invite":
      return t`This is an invite link. It opens once invites are here, so keep it until then.`;
    case "groups_not_yet":
      return t`That's a group invite. Groups are coming.`;
    case "not_an_invite_link":
      return t`That isn't an invite link for this app.`;
    case "invite_too_old":
      return t`This invite link is from an older Sylo. Ask the person who sent it for a new one.`;
    case "unknown_invite_version":
      return t`This invite needs a newer Sylo. Update the app, then open the link again.`;
    case "malformed_invite":
      return t`Part of this link is missing or changed. Ask for a new one.`;
  }
}

export function InviteLinkView({ kind, reading, typed, nothingToPaste, onType, onPaste, onLeave }: InviteLinkViewProps) {
  useLanguageUpdates();
  const title = kind === "group" ? t`Groups are coming` : t`Invites are coming`;
  const lede =
    kind === "group"
      ? t`Soon a link like this adds you to a group on Sylo. Keep it, and open it again once groups are here.`
      : t`Soon a link like this connects your Sylo with someone else's. Keep it, and open it again once invites are here.`;
  const line = nothingToPaste ? t`Nothing to paste. Copy the invite link first.` : reading === undefined ? undefined : readingLine(reading);
  return (
    <View style={styles.body}>
      <BrandHeading size="compact" align="center" title={title} lede={lede} />
      <Field
        accessibilityLabel={t`Invite link`}
        placeholder={t`Paste an invite link`}
        value={typed}
        onChangeText={onType}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        keyboardType="url"
        // a link is long, and a placeholder at the largest text is too: both wrap rather than run out of the field
        multiline
        testID="invite-link-field"
      />
      {line === undefined ? null : (
        <Text variant="footnote" color="secondary" align="center" accessibilityLiveRegion="polite" testID="invite-link-reading">
          {line}
        </Text>
      )}
      <View style={styles.actions}>
        <Button label={t`Paste an invite link`} onPress={onPaste} testID="invite-link-paste" />
        <DeclineButton label={t`Not now`} onPress={onLeave} style={styles.leave} testID="invite-link-leave" />
      </View>
    </View>
  );
}

// back to the screen the link opened over; a cold start has none, so it starts the app afresh (a replace over a warm start would stack a second start screen)
function leave() {
  leaveSheet(router, "/" as Href);
}

/**
 * The invite links' screen: a group's link, or any link in a build without people (`RELEASE.people` off), says what's coming (this file's
 * view); a person's invite in a build with people opens the real flow (./InviteOpenScreen.tsx).
 */
export function InviteLinkScreen({ kind }: { readonly kind: InviteKind }) {
  if (kind === "person" && RELEASE.people) {
    return <InviteOpenScreen />;
  }
  return <ComingScreen kind={kind} />;
}

function ComingScreen({ kind }: { readonly kind: InviteKind }) {
  const route = INVITE_ROUTES[kind];
  // what the link the app was opened with read as, taken as the screen opens
  const [opened, setOpened] = useState(() => takeOpenedInvite(route)?.reading);
  const [typed, setTyped] = useState("");
  const [nothingToPaste, setNothingToPaste] = useState(false);
  const focused = useIsFocused();
  // a link opened while the screen is on top: the router keeps this screen, so what that link read as replaces what it showed, paste and all
  useEffect(() => {
    if (!focused) {
      return undefined;
    }
    return onOpenedInvite(route, (taken) => {
      setOpened(taken?.reading);
      setTyped("");
      setNothingToPaste(false);
    });
  }, [focused, route]);
  const environment = buildSettings().env ?? "";
  const reading: InviteReading | undefined = typed.trim() === "" ? opened : readInviteHere(typed, environment);

  const type = (text: string) => {
    setNothingToPaste(false);
    setTyped(text);
  };
  const paste = async () => {
    const text = await Clipboard.getStringAsync().catch(() => "");
    if (text.trim() === "") {
      setNothingToPaste(true);
      return;
    }
    type(text);
  };

  return (
    <PairShell onBack={leave}>
      <InviteLinkView kind={kind} reading={reading} typed={typed} nothingToPaste={nothingToPaste} onType={type} onPaste={() => void paste()} onLeave={leave} />
    </PairShell>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  actions: { gap: 8 },
  leave: { alignSelf: "center" },
});
