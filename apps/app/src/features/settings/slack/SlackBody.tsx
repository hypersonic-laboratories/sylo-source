/** Grouped rows: Slack as one more Connectors-style page (the smallest change from what Settings already is). */
import { t } from "@lingui/core/macro";

import { useAgentName } from "@/state/onboarding";
import { Text } from "@/ui";
import { Group, PLATE_INSET, Row } from "../parts";
import { useSlack } from "./model";
import { CodeRow, disclosure, MachineRow, SlackPlate, styles, ThreadRow } from "./parts";

export function SlackBody() {
  const s = useSlack();
  const name = useAgentName();
  const { workspace, handle } = s;
  return (
    <>
      <Text variant="body" color="secondary" style={styles.lede}>
        {t`Talk to ${name} in Slack. It answers in the thread, and anything that needs your yes still comes to this app.`}
      </Text>
      {s.phase === "confirm" ? (
        <Group inset={PLATE_INSET} noteAbove={disclosure(s)}>
          <CodeRow code={s.code} />
          <Row
            leading={<SlackPlate />}
            title={t`Link ${handle} in ${workspace}?`}
            action={{ label: t({ message: "Link", context: "join your account to a workspace" }), onPress: s.confirm }}
          />
          <Row title={t`Cancel`} tone="action" onPress={s.unlink} />
        </Group>
      ) : (
        <Group inset={PLATE_INSET}>
          <Row
            leading={<SlackPlate />}
            title="Slack"
            line={s.phase === "linked" ? t`Linked · ${handle} in ${workspace}` : t`Use ${name} from Slack`}
            action={s.phase === "linked" ? { label: t`Unlink`, onPress: s.unlink, tone: "danger" } : { label: t`Connect Slack`, onPress: s.begin }}
          />
        </Group>
      )}
      {s.phase === "linked" ? (
        <>
          <Group note={t`Link and install are separate: ${name} needs both in ${workspace}.`}>
            <Row
              title={t`Add Sylo to ${workspace}`}
              line={s.installed ? t`Added` : t`Lets people in ${workspace} message Sylo`}
              action={s.installed ? undefined : { label: t`Add`, onPress: s.install }}
            />
          </Group>
          <Group
            title={t`Start Code sessions from Slack`}
            note={t`A message starting with code: starts a session in a copy of a folder you allowed, on that computer only, and never approves anything.`}
          >
            {s.machines.map((m) => (
              <MachineRow key={m.id} machine={m} onChange={(on) => s.setMachine(m.id, on)} />
            ))}
          </Group>
          {s.threads.length > 0 ? (
            <Group title={t`Code threads`}>
              {s.threads.map((x) => (
                <ThreadRow key={x.id} thread={x} />
              ))}
            </Group>
          ) : null}
        </>
      ) : null}
    </>
  );
}
