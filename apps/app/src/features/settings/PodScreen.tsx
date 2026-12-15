/**
 * Pod: where your Sylo lives, what it's doing, Seal now, and the moves ("Settings show where things are"). Your Sylo's page lives here now.
 *
 *   ┌ (☁) In the cloud                     ┐   the place: "In the cloud" / "On this Mac" / "On this PC" / "On Studio", and one line of what that means
 *   │     Always on. Stored encrypted…     │
 *   │ (◇) Status                   ⁙ Awake │   ← PodPulse animates here (its pages: Today, Pod)
 *   └──────────────────────────────────────┘
 *   ┌ Seal now                             ┐   ← a quiet command (sealed: "Unlock")
 *   └──────────────────────────────────────┘
 *   For when you're travelling: your pod stays closed until you unlock it.
 *   ON THIS MAC                                   only in that computer's own window while it keeps your Sylo ("On this PC" on a PC)
 *   ┌ Local model            Qwen3 30B   > ┐   Stored on (read-only), Keep this Mac awake (a switch)
 *   ┌ Move to the cloud                 Move ┐   at the foot: from the computer that hosts, or without it after a warning (./home/model.ts `homePage`);
 *   ┌ Move to this Mac / a computer      >  ┐   for a Sylo in the cloud (the build offers computers only when its release says so)
 *
 * The founder's call: Seal now stays, but quietly, here only. The pod is private either way, so the words never set "sealed" against an exposed
 * "awake"; they say what sealing is for. Never "self-hosted", "server" or "host" (./home/pod.ts), but for an install pinned to a server the person
 * runs: its place is "On your server", as that person set it up and calls it.
 *
 * Seal now runs the explicit seal (presence/pod.ts: 900 ms, the lock lands at 780 with `seal`);
 * the window curls the hedgehog and closes the ring, PodPulse's iris closes. Unlock is the quick
 * unseal at once, with no check of the person. A sample: the footer says nothing is encrypted yet.
 *
 * Dev: /settings/pod?autoplay=seal (seals, then unlocks). In the sample-data build the place comes from the seeds of Your Sylo's page
 * (./home/model.ts `sampleHomeRow`): no seed is the cloud, `?home=online` (or asleep, offline…) is "On Studio", `?home=online&where=mac` is the
 * Mac's own window with its "On this Mac" group (`&model=none`: no local model yet), `&where=pc` the PC's with "On this PC",
 * `?move=mac|pc|other` offers the move in for a Sylo in the cloud, `?home=online&drop=ask` opens the drop's warning, and `?home=online&where=mac&checking=1`
 * is the Mac's own window before it can tell whether it holds the Sylo.
 * /settings/home still opens, on this page.
 */
import { t } from "@lingui/core/macro";
import { type Href, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";

import { MOCK } from "@/api/config";
import { BACK_WORDS, leaveRefusedLine, movingElsewhereLine } from "@/core/home/copy";
import { usePinnedServer } from "@/core/server/use-pinned";
import { useTheme } from "@/design";
import { SERVER_WORDS } from "@/features/onboarding/server/words";
import { PodPulse } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sealPod, unlockPod, usePresence } from "@/presence";
import { useDevPinned } from "./dev-pinned";
import { DropWarningSheet } from "./home/DropWarningSheet";
import { HOME_WORDS } from "./home/model";
import { POD_WORDS, podPlace } from "./home/pod";
import { useHomePage } from "./home/use-home";
import { useHere, useMoveIn } from "./home/use-pod";
import { ErrorLine, type Glyph, Group, QuietLine, Row, SettingsPage, ToggleRow } from "./parts";

const CLOUD: Glyph = { ios: "cloud", android: "cloud", web: "cloud" };
const COMPUTER: Glyph = { ios: "desktopcomputer", android: "computer", web: "computer" };
const SERVER: Glyph = { ios: "server.rack", android: "database", web: "database" };
const POD: Glyph = { ios: "cube", android: "deployed_code", web: "deployed_code" };
const CHIP: Glyph = { ios: "cpu", android: "memory", web: "memory" };
const FOLDER: Glyph = { ios: "folder", android: "folder", web: "folder" };
const BOLT: Glyph = { ios: "bolt", android: "bolt", web: "bolt" };

/** Where the Model page's local model is set up (its sheet, once the Model page has one). */
const LOCAL_MODEL_HREF = "/settings/model" as Href;

export function PodScreen() {
  useDevPinned();
  useLanguageUpdates();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ autoplay?: string }>();
  const pod = usePresence((s) => s.snapshot.podState);
  const offline = usePresence((s) => s.snapshot.isOffline);
  const sealed = pod === "sealed";
  const moving = pod === "sealing" || pod === "unsealing";

  useEffect(() => {
    if (!__DEV__ || params.autoplay !== "seal") return;
    const ts = [setTimeout(() => void sealPod(), 1500), setTimeout(() => void unlockPod(), 4200)];
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const statusWord = podWord(pod, offline);
  // a Sylo on the person's own server: a fourth place, with the server's address, fingerprint and release (core/server/pinned.ts)
  const server = usePinnedServer();
  const page = useHomePage();
  const { view } = page;
  const place = podPlace(page.mode, page.computer);
  const here = useHere(page.mode, page.computer, page.system);
  const movedIn = useMoveIn(page.mode, page.where);
  // the move back's step under way, with what it sent or has left, said under the row until the cloud has it all (./home/move-back.ts)
  const backLine = page.move !== undefined && !page.move.whole && page.move.failed === undefined ? page.moveLine : undefined;
  // elsewhere than the computer that leaves, the same line stands where the cloud's word goes once it is back
  const quiet = view.action === "leave" || backLine === undefined ? view.back : elsewhereLine(backLine, page.move?.stuck !== undefined);

  return (
    <SettingsPage
      title={t`Pod`}
      footer={
        MOCK ? t`A sample pod, so you can see how sealing works: in this preview nothing is encrypted, and unlocking doesn’t use your keys yet.` : undefined
      }
    >
      {/* the place first (where the Sylo lives, from the machinery Your Sylo's page had), then Status, which says what is true */}
      <Group>
        {server === undefined ? (
          <Row icon={place.icon === "cloud" ? CLOUD : COMPUTER} title={place.title} line={place.line} />
        ) : (
          <Row icon={SERVER} title={SERVER_WORDS.podTitle} line={SERVER_WORDS.podLine} />
        )}
        <Row icon={POD} title={POD_WORDS.status} detail={statusWord} trailing={<PodPulse size={14} color={colors.text.secondary} />} />
      </Group>
      {server === undefined ? null : (
        <Group>
          <Row title={SERVER_WORDS.address} detail={server.origin.replace(/^https:\/\//, "")} />
          <Row title={SERVER_WORDS.fingerprint} detail={server.fingerprint} />
          <Row title={SERVER_WORDS.release} detail={server.release} />
        </Group>
      )}
      {/* a take-in under way or stopped, or the computer's state, in the home's own words */}
      {page.line !== undefined && page.mode === "cloud" ? (
        <Group plain>
          <Row title={page.line} />
        </Group>
      ) : null}

      {/* Seal now is a quiet command in the list, not a headline button: it's for the odd occasion
          (travel, a lost device), and its words never suggest the pod is exposed while awake */}
      {/* a note in every state, the same length, so sealing or unlocking never makes the page jump */}
      <Group plain note={sealed || pod === "unsealing" ? sealedNote() : sealNote()}>
        {sealed || pod === "unsealing" ? (
          <Row tone="action" title={t`Unlock`} onPress={() => void unlockPod()} busy={pod === "unsealing"} />
        ) : (
          <Row
            tone="action"
            title={t`Seal now`}
            onPress={() => void sealPod()}
            busy={pod === "sealing"}
            disabled={moving || offline}
            accessibilityHint={t`Closes your pod until you unlock it`}
          />
        )}
      </Group>

      {here.rows.length > 0 ? (
        <Group title={POD_WORDS.group(page.computer)}>
          {here.rows.map((row) => {
            switch (row.kind) {
              case "local":
                return <Row key={row.kind} icon={CHIP} title={row.title} detail={row.detail} href={LOCAL_MODEL_HREF} />;
              case "stored":
                return <Row key={row.kind} icon={FOLDER} title={row.title} {...(row.detail === undefined ? {} : { detail: row.detail })} />;
              case "awake":
                return <ToggleRow key={row.kind} icon={BOLT} title={row.title} line={row.line} value={row.value} onChange={here.setAwake} />;
            }
          })}
        </Group>
      ) : null}

      {/* the moves, from Your Sylo's page: back to the cloud from the computer that hosts, or without it; or in, for a Sylo in the cloud */}
      {view.action === "leave" ? (
        <Group plain noteAbove={HOME_WORDS.leaveNote(page.computer)}>
          <Row
            title={backTitle(page.move?.whole === true, page.left)}
            {...(backLine === undefined ? {} : { line: backLine })}
            {...(page.left ? {} : { action: { label: HOME_WORDS.move, onPress: page.leave, busy: page.busy, hint: BACK_WORDS.leaving } })}
          />
        </Group>
      ) : null}
      {/* the press only opens its warning (./home/DropWarningSheet.tsx): nothing is signed until the person accepts it there */}
      {view.action === "drop" && view.button !== undefined ? (
        <Group plain>
          <Row title={view.button} action={{ label: HOME_WORDS.move, onPress: page.drop, busy: page.busy, tone: "danger" }} />
        </Group>
      ) : null}
      {view.action === "checking" && view.line !== undefined ? (
        <Group plain>
          <Row title={view.line} />
        </Group>
      ) : null}
      {page.asking && view.warning !== undefined ? <DropWarningSheet warning={view.warning} onAccept={page.acceptDrop} onCancel={page.cancelDrop} /> : null}
      {movedIn.kind !== undefined ? (
        <Group plain>
          <Row
            title={movedIn.kind === "here" ? POD_WORDS.moveHere(movedIn.computer) : POD_WORDS.moveToComputer}
            line={POD_WORDS.moveLine}
            chevron
            onPress={movedIn.go}
          />
        </Group>
      ) : null}
      {quiet !== undefined ? <QuietLine text={quiet} /> : null}
      {page.refused !== undefined ? <ErrorLine text={leaveRefusedLine(page.refused) ?? page.refused} /> : null}
    </SettingsPage>
  );
}

/** The move back's line on a device other than the computer that leaves: a step says a move is under way; what holds it says so itself. */
function elsewhereLine(line: string, stuck: boolean): string {
  return stuck ? line : movingElsewhereLine(line);
}

/** The move back's row: in the cloud only once the cloud has it all, moving from the head until then, and the move to press before it. */
function backTitle(whole: boolean, left: boolean): string {
  if (whole) return BACK_WORDS.left;
  return left ? BACK_WORDS.leaving : BACK_WORDS.leave;
}

/** What Seal now is for, in plain terms (no comparison with the awake pod: it's private either way). */
const sealNote = (): string => t`For when you’re travelling: your pod stays closed until you unlock it.`;
/** While sealed: what sealed means (our privacy wording; the footer says this preview's pod is a sample). */
const sealedNote = (): string => t`While sealed, nobody can open your pod without your keys, including us.`;

/** The pod's state in one word, for a row's detail (here and on the Settings page): never ahead of the pod. */
export function podWord(pod: string, offline: boolean): string {
  if (pod === "sealing") return t`Sealing…`;
  if (pod === "sealed") return t`Sealed`;
  if (pod === "unsealing") return t`Opening…`;
  if (offline) return t`Offline`;
  if (pod === "working") return t`Working`;
  if (pod === "unreachable") return t`Can’t reach it`;
  return t`Awake`;
}
