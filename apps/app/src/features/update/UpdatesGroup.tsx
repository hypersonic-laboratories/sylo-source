/**
 * Settings → About → Updates, in a build that updates itself: the running build, Check for updates (asks at once and says the result in
 * words), and the same Update / Install action the strip offers. Nothing at all in any other build.
 */

import { t } from "@lingui/core/macro";
import { useState } from "react";
import { APP_NAME, CURRENT_BUILD, updater, useUpdater } from "@/core/self-update/updater";
import { checkWords, updateWords } from "@/core/self-update/words";
import { Group, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { runUpdateAction } from "./UpdateFrame";

export function UpdatesGroup() {
  useLanguageUpdates();
  const s = useUpdater();
  const [asked, setAsked] = useState(false);
  if (!updater.enabled) return null;
  const newer = updater.hasUpdate;
  const words = updateWords(s.phase, APP_NAME, s.progress, s.error, s.waiting);
  const busy = s.phase === "checking" || s.phase === "downloading" || s.phase === "verifying" || s.phase === "installing";
  const current = CURRENT_BUILD === null ? null : `${CURRENT_BUILD}`;
  // what a check came to is said only after the person asked, so opening About doesn't read out the launch check
  const result = asked || newer ? checkWords(s, newer, APP_NAME, current) : undefined;
  return (
    <Group title={t`Updates`}>
      <Row title={APP_NAME} detail={current === null ? undefined : t`Build ${current}`} />
      {newer && words.action ? (
        <Row title={words.text} busy={busy} action={{ label: words.action, onPress: () => runUpdateAction(s.phase), disabled: busy }} />
      ) : null}
      <Row
        title={t`Check for updates`}
        tone="action"
        busy={s.phase === "checking"}
        line={result}
        onPress={() => {
          setAsked(true);
          void updater.check({ force: true });
        }}
      />
    </Group>
  );
}
