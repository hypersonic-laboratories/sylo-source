/**
 * What Remote says when a computer is not ready to follow its sessions, and while the first read is on its way: one card for every state (./readiness.ts
 * words it, with at most one act) and the bones. The new-session screen draws them.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { openSystem } from "@/core/links/open-url";
import { useCopy } from "@/core/platform/use-copy";
import { Note } from "@/features/hands/parts";
import { RemoteToggle } from "@/features/hands/RemoteRow";
import { isThisMac } from "@/features/hands/remote";
import { HANDS_HERE, useHands } from "@/features/hands/store";
import { Group } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Skeleton, SkeletonText } from "@/ui";
import { type Host, SIGN_IN_COMMAND } from "./model";
import { Notice } from "./Parts";
import { type Readiness, readinessWords } from "./readiness";
import { setup } from "./setup";
import { useCode } from "./store";

/** Whether a computer Remote lists is the Mac this window is the desktop app of: the one place the Remote switch is on the screen itself. */
export function useThisMac(host: Host | undefined): boolean {
  const state = useHands((s) => s.state);
  return HANDS_HERE && host !== undefined && isThisMac(state, host);
}

/** This Mac's own switch, with the Mac's answer under it: in place of telling the person to open Sylo on the Mac they are already using. */
export function CodeSwitchHere() {
  useLanguageUpdates();
  return (
    <View style={styles.here}>
      <Group plain>
        <RemoteToggle note="remote" />
      </Group>
      <Note at="remote" />
    </View>
  );
}

/** One computer that can't take work, in the new-session area: what is wrong, one line, and at most the one act that helps (words: ./readiness.ts). */
export function StateCard({ host, readiness }: { host: Host; readiness: Readiness }) {
  useLanguageUpdates();
  const source = useCode((s) => s.source);
  const { copy } = useCopy();
  const here = useThisMac(host);
  const words = readinessWords(readiness, host.label, Date.now());
  const act = words.action;
  const press = act
    ? () => {
        if (act.does === "copy") void copy(SIGN_IN_COMMAND.claude);
        else if (act.does === "install") void openSystem(CLAUDE_CODE_INSTALL);
        else if (source) void setup.fix(source, host.id, "look_again");
      }
    : undefined;
  return (
    <Notice
      icon={words.icon}
      tone={words.tone === "attention" ? "warn" : "plain"}
      title={words.title}
      line={words.line}
      {...(act && press ? { action: act.label, onAction: press } : {})}
      below={readiness.kind === "remote_off" && here ? <CodeSwitchHere /> : undefined}
    />
  );
}

export function Loading() {
  useLanguageUpdates();
  return (
    <View style={styles.loading}>
      <Skeleton
        loading
        label={t`Reading your sessions`}
        bones={
          <View style={styles.bones}>
            <SkeletonText variant="body" widths={["64%"]} />
            <SkeletonText variant="body" widths={["78%"]} />
            <SkeletonText variant="body" widths={["52%"]} />
            <SkeletonText variant="body" widths={["70%"]} />
          </View>
        }
      >
        {null}
      </Skeleton>
    </View>
  );
}

/** Where Claude Code is installed from: the card's one act for a computer that has none. */
const CLAUDE_CODE_INSTALL = "https://docs.claude.com/en/docs/claude-code/setup";

const styles = StyleSheet.create({
  here: { alignSelf: "stretch" },
  loading: { padding: 20 },
  bones: { gap: 22, alignSelf: "stretch" },
});
