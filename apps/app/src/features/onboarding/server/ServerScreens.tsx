/**
 * "Use your own server", "Is this your server?" and the stop screen: the three faces of ./flow.ts, each on the page every simple onboarding step
 * stands on (StepFrame), with the confirmations of leaving (the desktop window's Leave, and Leave anyway). Reached only from the sign-in heading's
 * hidden entry, or from the pinned server's label under it (Change, and Leave in the desktop window), never by a link, a scheme, a code or a
 * notification: the person opens it and types the address.
 *
 *   Your server                      Your server                         Your server
 *   Use your own server              Is this your server?                This server isn't the one you set up
 *   [ (globe) | sylo.example.com ]   Address  sylo.example.com           sylo.example.com
 *   ! Can't reach this address       Code     K7MPQ 9WX4J 3HDRT ZB8EN    This phone set up        K7MPQ 9WX4J 3HDRT ZB8EN
 *   [ Continue ]                     [ Use this server ]                 The server at this address now shows  ABCDE …
 *                                                                        Nothing was sent to it.  [ Try again ] [ Leave this server ]
 */
import { SymbolView } from "expo-symbols";
import { useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { StepFrame } from "@/features/onboarding/StepFrame";
import { EmailPlate } from "@/features/onboarding/signin/EmailPlate";
import { Button, Text } from "@/ui";
import type { AddressLine, ServerFlow, ServerView } from "./flow";
import { SERVER_WORDS as W } from "./words";

export function useServerView(flow: ServerFlow): ServerView {
  return useSyncExternalStore(
    flow.subscribe,
    () => flow.view,
    () => flow.view,
  );
}

/** The address as a person reads it: the host, and a port other than the default. */
export function shownOrigin(origin: string): string {
  return origin.replace(/^https:\/\//, "");
}

/** The fingerprint's four groups, spaced for reading aloud and comparing. */
function Groups({ fingerprint, label }: { fingerprint: string; label: string }) {
  const groups = fingerprint.split("-");
  return (
    <Text variant="title.3" style={styles.groups} accessibilityLabel={`${label}: ${groups.map((group) => group.split("").join(" ")).join(", ")}`}>
      {groups.join("  ")}
    </Text>
  );
}

function Line({ line }: { line: AddressLine }) {
  const { colors: c } = useTheme();
  const words = line.kind === "invalid" ? W.invalid : W.problem(line.problem);
  return (
    <View style={styles.noteRow}>
      <SymbolView
        name={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }}
        size={14}
        tintColor={c.status.dangerText}
        style={styles.noteIcon}
      />
      <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.noteText}>
        {words}
      </Text>
    </View>
  );
}

/** The address field, its line, and Continue. */
export function AddressStep({
  flow,
  view,
  changing,
  onBack,
}: {
  flow: ServerFlow;
  view: Extract<ServerView, { step: "address" }>;
  changing: boolean;
  onBack: () => void;
}) {
  return (
    <StepFrame
      eyebrow={W.eyebrow}
      title={changing ? W.changeTitle : W.title}
      lede={changing ? W.changeLede : W.lede}
      onBack={onBack}
      footer={
        <View style={styles.footer}>
          <Button
            label={W.go}
            onPress={() => void flow.submit()}
            loading={view.checking}
            busyLabel={W.checking(view.text.trim())}
            dimmed={view.text.trim() === ""}
          />
        </View>
      }
    >
      <View style={styles.field}>
        <EmailPlate
          kind="server"
          value={view.text}
          onChangeText={(text) => flow.type(text)}
          onSubmit={() => void flow.submit()}
          invalid={view.line !== undefined}
          editable={!view.checking}
        />
        <View style={styles.note}>{view.line ? <Line line={view.line} /> : null}</View>
      </View>
    </StepFrame>
  );
}

/** "Is this your server?": the address and the fingerprint to compare with the server's own output. */
export function CheckStep({ flow, view }: { flow: ServerFlow; view: Extract<ServerView, { step: "check" }> }) {
  return (
    <StepFrame
      eyebrow={W.eyebrow}
      title={W.checkTitle}
      lede={W.checkLede}
      onBack={() => flow.back()}
      footer={
        <View style={styles.footer}>
          <Button label={W.use} onPress={() => void flow.use()} loading={view.busy} />
        </View>
      }
    >
      <View style={styles.facts}>
        <Text variant="footnote" color="secondary">
          {W.address}
        </Text>
        <Text variant="body" style={styles.value}>
          {shownOrigin(view.server.origin)}
        </Text>
        <Text variant="footnote" color="secondary" style={styles.gap}>
          {W.fingerprint}
        </Text>
        <Groups fingerprint={view.server.fingerprint} label={W.fingerprint} />
        {view.before ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.gap}>
            {W.before}
          </Text>
        ) : null}
      </View>
    </StepFrame>
  );
}

/** Another key answers at the server's address: the two fingerprints, nothing sent, and only Try again or Leave this server. */
export function ChangedStep({ flow, view }: { flow: ServerFlow; view: Extract<ServerView, { step: "changed" }> }) {
  return (
    <StepFrame
      eyebrow={W.eyebrow}
      title={W.changedTitle}
      lede={shownOrigin(view.origin)}
      footer={
        <View style={styles.footer}>
          <Button label={W.again} onPress={() => void flow.again()} disabled={view.busy} />
          <Button variant="secondary" label={W.leave} onPress={() => void flow.leaveServer()} loading={view.busy} accessibilityHint={W.leaveHint} />
        </View>
      }
    >
      <View style={styles.facts}>
        <Text variant="footnote" color="secondary">
          {W.setUp}
        </Text>
        <Groups fingerprint={view.pinned} label={W.setUp} />
        {view.shown === undefined ? null : (
          <>
            <Text variant="footnote" color="secondary" style={styles.gap}>
              {W.nowShows}
            </Text>
            <Groups fingerprint={view.shown} label={W.nowShows} />
          </>
        )}
        <Text variant="subheadline.strong" style={styles.gap}>
          {W.nothingSent}
        </Text>
        {view.tried === undefined ? null : (
          <View style={styles.gap}>
            <Line line={{ kind: "problem", problem: view.tried }} />
          </View>
        )}
        {view.stopped === undefined ? null : (
          <>
            <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.gap}>
              {W.leaveStopped(view.stopped, "stop")}
            </Text>
            {view.anyway === true ? (
              <View style={styles.gap}>
                <Button variant="ghost" label={W.anywayOffer} onPress={() => flow.askLeaveAnyway()} disabled={view.busy} />
              </View>
            ) : null}
          </>
        )}
      </View>
    </StepFrame>
  );
}

/**
 * Leave this server, from the sign-in screen's label in the desktop window, whose web build has no system alert: the alert's own words, then Leave or
 * Cancel. A leave that stopped says why here, as the alert after it does on a phone, with Leave anyway where the owner offers it.
 */
export function LeaveStep({ flow, view }: { flow: ServerFlow; view: Extract<ServerView, { step: "leave" }> }) {
  return (
    <StepFrame
      eyebrow={W.eyebrow}
      title={W.leaveTitle}
      lede={shownOrigin(view.origin)}
      footer={
        <View style={styles.footer}>
          <Button variant="danger" label={W.leaveConfirm} onPress={() => void flow.confirmLeave()} loading={view.busy} />
          <Button variant="secondary" label={W.cancel} onPress={() => flow.cancelLeave()} disabled={view.busy} />
        </View>
      }
    >
      <View style={styles.facts}>
        <Text variant="body">{W.leaveWarning}</Text>
        {view.stopped === undefined ? null : (
          <>
            <Text variant="subheadline.strong" style={styles.gap}>
              {W.leaveStoppedTitle}
            </Text>
            <Text variant="footnote" color="danger" accessibilityRole="alert">
              {W.leaveStopped(view.stopped, "sign-in")}
            </Text>
            {view.anyway === true ? (
              <View style={styles.gap}>
                <Button variant="ghost" label={W.anywayOffer} onPress={() => flow.askLeaveAnyway()} disabled={view.busy} />
              </View>
            ) : null}
          </>
        )}
      </View>
    </StepFrame>
  );
}

/**
 * Leave anyway, after a leave stopped: what it does, said plainly before it is done (this phone's keys for the server go for good, the account
 * stays on the server, and a key rotation this phone hadn't finished goes with them), then Leave anyway or Cancel. Nothing is done before it.
 */
export function LeaveAnywayStep({ flow, view }: { flow: ServerFlow; view: Extract<ServerView, { step: "leave-anyway" }> }) {
  return (
    <StepFrame
      eyebrow={W.eyebrow}
      title={W.anywayTitle}
      lede={shownOrigin(view.origin)}
      footer={
        <View style={styles.footer}>
          <Button variant="danger" label={W.anywayGo} onPress={() => void flow.leaveAnyway()} loading={view.busy} />
          <Button variant="secondary" label={W.cancel} onPress={() => flow.cancelLeaveAnyway()} disabled={view.busy} />
        </View>
      }
    >
      <View style={styles.facts}>
        {W.anywayLines(view.stake).map((line, at) => (
          <Text key={line} variant="body" style={at === 0 ? undefined : styles.gap}>
            {line}
          </Text>
        ))}
        {view.failed === true ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.gap}>
            {W.anywayFailed}
          </Text>
        ) : null}
      </View>
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  footer: { gap: 8, alignItems: "stretch" },
  field: { gap: 8 },
  note: { minHeight: 20 },
  noteRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  noteIcon: { marginTop: 2 },
  noteText: { flex: 1 },
  facts: { gap: 4 },
  value: { fontVariant: ["tabular-nums"] },
  groups: { fontVariant: ["tabular-nums"], letterSpacing: 1 },
  gap: { marginTop: 16 },
});
