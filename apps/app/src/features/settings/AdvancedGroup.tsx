/**
 * The Advanced group at the foot of Settings → Autonomy: the settings few people need, each with one plain line. Today one: how many tasks go at once (the commands spec, rule 82),
 * a stepper from 1 up to what one Sylo was measured to carry. It shows only once your Sylo can take it, so an older server never offers a setting it ignores.
 *
 *   Advanced
 *   ┌ Tasks at once                              −  10  + ┐
 *   │ More tasks at once uses Sparks or your model usage faster. │
 *   └──────────────────────────────────────────────────────┘
 */

import { t } from "@lingui/core/macro";
import { useLanguageUpdates } from "@/i18n/Provider";
import { StepperRow } from "./controls";
import { Group } from "./parts";
import { useTasksAtOnceControl } from "./tasks-at-once";
import { TASKS_AT_ONCE_MAX, TASKS_AT_ONCE_MIN, TASKS_AT_ONCE_WORDS } from "./tasks-at-once-words";

export function AdvancedGroup() {
  useLanguageUpdates();
  const tasks = useTasksAtOnceControl();
  if (!tasks.available) return null;
  return (
    <Group title={t`Advanced`}>
      <StepperRow
        key="tasks-at-once"
        title={TASKS_AT_ONCE_WORDS.title}
        line={TASKS_AT_ONCE_WORDS.line}
        value={tasks.count}
        words={TASKS_AT_ONCE_WORDS.value(tasks.count)}
        min={TASKS_AT_ONCE_MIN}
        max={TASKS_AT_ONCE_MAX}
        onChange={tasks.set}
      />
    </Group>
  );
}
