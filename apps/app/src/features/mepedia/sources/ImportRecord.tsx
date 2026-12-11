/**
 * What an import keeps of itself, under its Importing view (../imports/ImportLiveScreen): where the paste came from and how far reading it got, the
 * words (shown a part at a time, only on a press, and never for a whole history), the subjects named most, the ways to delete the words or forget the import, and, when
 * nothing in the paste was about the person, the way to send it as a message. These were the import's source page; the view is the one place now.
 *
 *   The paste                                  where from, when, how far it got, whether its words are kept
 *   The pasted words                           [ Show the pasted words ]
 *   Named most                                 Oakland 2, San Francisco 2
 *   ( Hold to delete the pasted words )        the facts found in them stay
 *   ( Hold to forget 75 facts )                asks first; no put-back
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ListedSource } from "@sylo/protocol/client/frames";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { announce } from "@/design";
import { Group, Row } from "@/features/settings/parts";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, HoldToForget, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { statusView } from "../imports/status-view";
import type { NotedLine } from "../noted/source";
import { ImportLines, PastedWords } from "./SourceParts";
import { savedView } from "./saved";
import { sendAsMessage, useSendAsMessage } from "./send-as-message";
import type { SourcesSource } from "./source";
import { useSourcesState } from "./use-sources";
import { actWhy, broughtWhole, factsOfSource, forgetDone, forgetView, importView, offersErase } from "./view";

/** The state of forgetting this import: working, failed, or done (and then the import is gone). */
export function useForgetting(sources: SourcesSource, id: string) {
  const state = useSourcesState(sources);
  const forgot = state.forgetting?.source === id ? state.forgetting : undefined;
  const deleting = state.deleting?.source === id ? state.deleting : undefined;
  // what the last visit left (a forgetting nobody dismissed) is let go on the way in and on the way out
  useEffect(() => {
    sources.settleForget();
    sources.settleDelete();
    return () => {
      sources.settleForget();
      sources.settleDelete();
    };
  }, [sources]);
  return { forgot, deleting, state };
}

/**
 * "Forgot 75 facts. This import is gone.": the view says it in place of itself, once your Sylo has. `said`: the words the hold named (the same count the hold
 * said); without them, only a forgotten import is here, so none removed is said as that.
 */
export function ForgotPage({ removed, said, onDone }: { removed: number; said?: string | undefined; onDone: () => void }) {
  useLanguageUpdates();
  // the page says it itself, in a live region: a toast of the same words floated over the Done button on a wide window
  return (
    <View style={styles.gone}>
      <Text variant="headline" accessibilityLiveRegion="polite" aria-live="polite">
        {said ?? forgetDone(removed, 1, true)}
      </Text>
      <Text variant="subheadline" color="secondary">
        <Trans>This import is gone.</Trans>
      </Text>
      <Button label={t`Done`} variant="ink" haptic={null} onPress={onDone} />
    </View>
  );
}

export function ImportRecord({
  source,
  lines,
  sources,
  forgot,
  deleting,
  imports,
}: {
  source: ListedSource;
  /** The facts held on this device, or undefined before they have been read: no count is said till then. */
  lines: readonly NotedLine[] | undefined;
  sources: SourcesSource;
  forgot: ReturnType<typeof useForgetting>["forgot"];
  deleting: ReturnType<typeof useForgetting>["deleting"];
  /** Whether this device can ask your Sylo to delete the import's words. */
  imports: boolean;
}) {
  useLanguageUpdates();
  const name = useAgentName();
  const now = useNow();
  const id = source.source;
  const facts = factsOfSource(lines ?? [], id);
  const imported = importView(source, now, name);
  const saved = facts.length > 0 ? savedView(facts) : undefined;
  const [toast, setToast] = useState<string | null>(null);
  const failure = forgot?.kind === "failed" ? forgot : deleting?.kind === "failed" ? deleting : undefined;
  const asked = forgetView(source);
  const changing = forgot?.kind === "working";
  // the server says it is forgetting too (another device's hold, or the device's own before the answer): the same, the head above says Forgetting… and this nothing
  const forgetting = statusView(source.status).phase === "forgetting";
  const said = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (forgot?.kind === "done") {
      const words = forgot.said ?? forgetDone(forgot.removed, facts.length, true);
      if (said.current !== words) {
        said.current = words;
        announce(words, { shownIn: "live-region" });
      }
    }
  }, [forgot, facts.length]);
  // a forget in flight says only what the screen above says (its title and Forgetting…): the record's status, counts and hold change under it as the facts go
  if (changing || forgetting) return null;
  return (
    <View style={styles.record}>
      <Group title={imported.record}>
        <ImportLines view={imported} />
      </Group>

      {imported.nothing ? <SendAsMessage id={id} sources={sources} name={name} onSent={() => setToast(t`Sent to Chat.`)} /> : null}

      {imported.body === "kept" && imported.words !== undefined ? (
        <Group title={imported.words.title}>
          <PastedWords id={id} sources={sources} name={name} words={imported.words} />
        </Group>
      ) : null}

      {saved !== undefined && saved.subjects.length > 0 ? (
        <Group title={t`Named most`}>
          {saved.subjects.map((subject) => (
            <Row key={subject.key} title={subject.name} detail={String(subject.count)} />
          ))}
        </Group>
      ) : null}

      {failure ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {actWhy(failure.why, name)}
        </Text>
      ) : null}

      {/* an import that was all brought in before kept no words of its own to delete: removing it is the one hold, never two red ones */}
      {offersErase(source, imported.body, imports) ? (
        <View style={styles.acts}>
          <HoldToForget
            label={imported.erase.label}
            action={imported.erase.action}
            hint={imported.erase.hint}
            disabled={deleting?.kind === "working"}
            onConfirm={() => sources.deleteBody(source)}
          />
          <Text variant="footnote" color="tertiary">
            {imported.erase.stay}
          </Text>
        </View>
      ) : null}

      {/* a forgotten import keeps nothing: there is nothing left to hold to forget */}
      {imported.forgotten === undefined && (source.facts > 0 || broughtWhole(source)) ? (
        <View style={styles.acts}>
          <Text variant="subheadline" color="secondary">
            {asked.lead}
          </Text>
          {asked.body.map((line) => (
            <Text key={line} variant="footnote" color="tertiary">
              {line}
            </Text>
          ))}
          <HoldToForget
            key={source.facts}
            label={asked.label}
            action={asked.action}
            hint={asked.hint}
            disabled={changing}
            onConfirm={() => sources.forget(source, asked.done)}
          />
        </View>
      ) : null}
      <Toast message={toast} onDone={() => setToast(null)} bottom={24} />
    </View>
  );
}

/** "Nothing here was about you": the words can go to Chat as an ordinary message, only when the person taps; once sent, the button is done. */
function SendAsMessage({ id, sources, name, onSent }: { id: string; sources: SourcesSource; name: string; onSent: () => void }) {
  useLanguageUpdates();
  const stand = useSendAsMessage(id);
  const sent = stand === "sent";
  const send = async () => {
    if (await sendAsMessage.send(sources, id)) onSent();
  };
  return (
    <View style={styles.acts}>
      <Text variant="subheadline" color="secondary" accessibilityLiveRegion="polite">
        {sent ? t`Sent to Chat as your message.` : t`If you meant ${name} to read it, send it as a message.`}
      </Text>
      <Button
        label={sent ? t`Sent to Chat` : t`Send it as a message`}
        variant="secondary"
        block={false}
        loading={stand === "sending"}
        disabled={sent}
        onPress={() => void send()}
        accessibilityHint={sent ? undefined : t`Sends the words to Chat as your message`}
      />
      {typeof stand === "object" ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {stand.failed}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  record: { gap: 16 },
  acts: { gap: 10 },
  gone: { gap: 10, paddingVertical: 24, paddingHorizontal: 16 },
});
