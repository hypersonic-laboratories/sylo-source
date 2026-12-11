/**
 * VaultRequestDock: your Sylo's requests to change the Vault or the autonomy level, at the conversation's end beside the confirm cards
 * (client protocol, rules 819 to 824). The person can tell their Sylo in chat to save or update a login, add or update a card, or change how
 * much it does on its own; the card says which, with only what isn't secret (a site, a username, a card's nickname, a level).
 *
 *   ╭ (✓) Maple wants to save your netflix.com login ╮   the designed approval card (../approval/ActionApprovalCard), its words from ./words
 *   │ Username   ana@example.com                      │
 *   │ You type the password yourself. It goes to your Vault.
 *   │ ◷ Maple waits until 9:44. If you don’t answer, nothing changes.
 *   │ [ Open ]  [ Not now ]                           │   Open is the Vault's own form, prefilled; a level asks "Change it"
 *   ╰─────────────────────────────────────────────────╯
 *
 * - A login or a card the person just asked for opens its form at once, on the device they are using (the app in front, the request seconds old):
 *   the card is the way in for a request that came while they were elsewhere. Nothing private is asked in the chat: what isn't known is left empty
 *   in the form (`autoOpens`).
 * - Open goes to Add a login or Add a card (../../vault/requests.ts plans which: an edit opens the one record that matches, else Add). The
 *   person types the secret there, passes the device's own check, and the form writes and answers `done`. Change it asks the device's own
 *   check of the person here, and answers `done` once it passes. A check that fails or is dismissed changes nothing and leaves the card open.
 * - For a level, the SERVER sets it on `done`: this device sends no autonomy_set.
 * - Hidden entirely where the connection takes no such requests (a companion, an older edge): `takesVaultRequests`.
 * - Why at the end: a request names no message and waits 5 minutes at most, so it waits where "now" is (../asks/ChatAsks.tsx). Every open
 *   request shows on every thread.
 * - One answer per card: a press on a card already answered, or ended, sends nothing. An ended card stays a few seconds as its receipt.
 * - The answers rest for half a second after a card shows or the cards move (../cards/rest): a finger on its way lands on nothing.
 * - Screen readers hear a card arrive and what became of it.
 *
 * Dev: /chat?state=vault-* (../dev/vault-requests.ts).
 */

import { t } from "@lingui/core/macro";
import type { VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import { router } from "expo-router";
import { useEffect, useReducer, useRef, useState } from "react";
import { AppState, Platform, StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import { inDesktopApp } from "@/core/platform/web-passkey";
import { announce, distance, useReducedMotion } from "@/design";
import { canConfirmWithPasskey, confirmWithPasskey } from "@/features/vault/passkey";
import { planVaultRequest } from "@/features/vault/requests";
import { useVault } from "@/features/vault/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { swapExit } from "@/ui/swap";

import { LEVEL } from "../../onboarding/autonomy/copy";
import { ActionApprovalCard } from "../approval/ActionApprovalCard";
import { AskColumn } from "../asks/AskColumn";
import { newPressRest } from "../cards/rest";
import { autoOpenStep, type VaultShelfCard, vaultShelf } from "./shelf";
import { useVaultRequestChat, type VaultRequestChat } from "./source";
import { vaultAsk, vaultOutcome } from "./words";

export type VaultRequestDockProps = {
  name: string;
  /** The dock grew (a card arrived): the chat keeps the conversation's end in view above it. */
  onGrow?: () => void;
};

export function VaultRequestDock({ name, onGrow }: VaultRequestDockProps) {
  const chat = useVaultRequestChat();
  if (chat === undefined) return null;
  return <Gate key={chatKey(chat)} chat={chat} name={name} onGrow={onGrow} />;
}

/** A dock per chat: another session's requests never show under this one's. */
const keys = new WeakMap<VaultRequestChat, string>();
let chats = 0;
function chatKey(chat: VaultRequestChat): string {
  let key = keys.get(chat);
  if (key === undefined) {
    chats += 1;
    key = `chat-${chats}`;
    keys.set(chat, key);
  }
  return key;
}

/** Shows nothing where the connection takes no requests (a companion, an older edge), and follows it as that changes. */
function Gate({ chat, name, onGrow }: { chat: VaultRequestChat; name: string; onGrow: (() => void) | undefined }) {
  const [takes, setTakes] = useState(chat.takesVaultRequests);
  useEffect(() => {
    setTakes(chat.takesVaultRequests);
    return chat.subscribe(() => setTakes(chat.takesVaultRequests));
  }, [chat]);
  return takes ? <Cards chat={chat} name={name} onGrow={onGrow} /> : null;
}

const OS = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : inDesktopApp() ? "desktop" : "web";

const makeWords = (name: string, site: string) => t`Save the ${site} login ${name} is making`;
const changeLevelWords = (name: string, level: string) => t`Change how much ${name} does on its own to ${level}`;

function Cards({ chat, name, onGrow }: { chat: VaultRequestChat; name: string; onGrow: (() => void) | undefined }) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  // the chat's own shelf, kept past this screen: mounted again, every answer and receipt is where it was (./shelf)
  const [shelf] = useState(() => vaultShelf(chat, chat.vaultRequests));
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const checking = useRef(new Set<string>());
  // an answer the session takes is the card's; one it can't (it no longer holds the request) ends the card as your Sylo having stopped asking,
  // never a "Done" for an answer that didn't go
  const answer = (requestId: string, outcome: "done" | "declined" | "unable") => {
    if (chat.answerVaultRequest(requestId, outcome)) shelf.answered(requestId, outcome);
    else {
      const known = shelf.list(Date.now()).find((entry) => entry.request.requestId === requestId);
      if (known !== undefined) shelf.heard({ ...known.request, state: "closed" }, Date.now());
    }
  };
  const answerOf = useRef(answer);
  answerOf.current = answer;
  // the requests whose form this device opened by itself, once each, and the way to open one (set below, where the form's route is known)
  const autoOpened = useRef(new Set<string>());
  const openForm = useRef<((request: VaultRequestFrame) => void) | undefined>(undefined);
  // whether this device can confirm it's the person with a passkey: one that can't says so to each request, which waits for another device.
  // Asked again each time the app comes to the front, since the person may have set a screen lock in Settings and come straight back.
  const [confirms, setConfirms] = useState<boolean | undefined>(undefined);
  const confirmsNow = useRef<boolean | undefined>(undefined);
  confirmsNow.current = confirms;
  useEffect(() => {
    let live = true;
    const probe = () => {
      void canConfirmWithPasskey().then((can) => {
        if (live) setConfirms(can);
      });
    };
    probe();
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "active") probe();
    });
    return () => {
      live = false;
      watch.remove();
    };
  }, []);

  // what your Sylo says of its requests, as it says it; and the chat's own changes (a connection starting over) checked against the shelf
  useEffect(() => {
    const unhear = chat.onVaultRequests((event) => {
      shelf.heard(event.request, Date.now());
      shelf.sync(chat.vaultRequests, Date.now());
      redraw();
      // not on a device that can't confirm it's the person (rule 821): its card says so and waits for another. One that hasn't found out yet asks first.
      const requestId = event.request.requestId;
      const step = autoOpenStep(event.request, Date.now(), AppState.currentState === "active", confirmsNow.current);
      if (step !== "wait" && !autoOpened.current.has(requestId)) {
        const open = () => {
          if (autoOpened.current.has(requestId)) return;
          autoOpened.current.add(requestId);
          openForm.current?.(event.request);
        };
        if (step === "open") open();
        else
          void canConfirmWithPasskey().then((can) => {
            // after the probe the request may have ended and the app gone to the back: the form opens only if it is still asked and in front
            if (can && shelf.answerable(requestId) && AppState.currentState === "active") open();
          });
      }
    });
    const unwatch = chat.subscribe(() => {
      if (shelf.sync(chat.vaultRequests, Date.now())) redraw();
    });
    return () => {
      unhear();
      unwatch();
    };
  }, [chat, shelf]);

  const now = Date.now();
  const entries = shelf.list(now);
  const unanswerable = confirms === false ? entries.filter((entry) => shelf.answerable(entry.request.requestId)).map((entry) => entry.request.requestId) : [];
  const unanswered = unanswerable.join("|");
  useEffect(() => {
    if (unanswered === "") return;
    let live = true;
    // asked once more just before saying so: what the probe saw at mount or at the last foreground may be out of date (a lock set since)
    void canConfirmWithPasskey().then((can) => {
      if (!live) return;
      if (can) {
        setConfirms(true);
        return;
      }
      for (const requestId of unanswered.split("|")) {
        if (!shelf.answerable(requestId)) continue;
        answerOf.current(requestId, "unable");
      }
      redraw();
    });
    return () => {
      live = false;
    };
  }, [chat, shelf, unanswered]);
  // a receipt leaves when its time is up; a request's time passing on this device's clock turns the yes off
  const leaving = shelf.nextLeaving();
  const expiring = entries.filter((e) => e.request.state === "open" && e.request.expires > now).map((e) => e.request.expires);
  const nextAt = Math.min(leaving ?? Number.POSITIVE_INFINITY, ...expiring);
  useEffect(() => {
    if (!Number.isFinite(nextAt)) return;
    const timer = setTimeout(redraw, Math.max(0, nextAt - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [nextAt]);

  // the rest a card's answers take
  const [rest] = useState(newPressRest);
  const waiting = entries.filter((e) => e.request.state === "open" && e.answered === undefined).map((e) => ({ cardId: e.request.requestId, reading: "open" }));
  const reads = waiting.map((card) => `${card.cardId} ${card.reading}`).join("|");
  useEffect(() => {
    rest.drew(waiting, Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rest, reads]);

  const taken = (entry: VaultShelfCard) =>
    shelf.answerable(entry.request.requestId) &&
    !checking.current.has(entry.request.requestId) &&
    rest.takes({ cardId: entry.request.requestId, reading: "open" }, Date.now());

  const notNow = (entry: VaultShelfCard) => () => {
    if (!taken(entry)) return;
    answer(entry.request.requestId, "declined");
    redraw();
  };

  // the form of a login or a card, opened on this device: by "Open", or by itself when the person has just asked. It answers `done` itself, after
  // the person typed the secret and passed the device's check.
  const open = (request: VaultRequestFrame): boolean => {
    const plan = planVaultRequest(request.ask, useVault.getState());
    if (plan.kind !== "open") return false;
    router.push({ pathname: plan.route, params: { request: request.requestId, ...plan.params, ...(plan.edit === undefined ? {} : { edit: plan.edit }) } });
    return true;
  };
  openForm.current = (request) => {
    if (shelf.answerable(request.requestId)) open(request);
  };

  const yes = (entry: VaultShelfCard) => () => {
    if (!taken(entry)) return;
    const { requestId, ask } = entry.request;
    if (open(entry.request)) return;
    const plan = planVaultRequest(ask, useVault.getState());
    if (plan.kind === "make" && ask.what === "login" && ask.site !== undefined) {
      checking.current.add(requestId);
      shelf.failed(requestId, undefined);
      // the device's own check, then the Vault's chain, a `logins` sub-intent and the answer, all in the chat (`grantLogins`): nothing is signed or sent before the check says ok
      void chat
        .grantLogins(requestId, () => confirmWithPasskey(makeWords(name, ask.site as string)))
        .then((result) => {
          checking.current.delete(requestId);
          if (result === "done") shelf.answered(requestId, "done");
          else if (result === "unable") shelf.answered(requestId, "unable");
          else if (result === "failed") {
            shelf.failed(requestId, t`Couldn’t check that it’s you. Try again.`);
            announce(t`Couldn’t check that it’s you. Try again.`, { assertive: true, shownIn: "live-region" });
          }
          redraw();
        });
      return;
    }
    if (plan.kind !== "level") return;
    checking.current.add(requestId);
    shelf.failed(requestId, undefined);
    void confirmWithPasskey(changeLevelWords(name, LEVEL[plan.level].title)).then((checked) => {
      checking.current.delete(requestId);
      if (checked === "unable" && shelf.answerable(requestId)) {
        answer(requestId, "unable");
      } else if (checked === "ok" && shelf.answerable(requestId)) {
        // the server sets the level itself on `done`: no autonomy_set from here
        answer(requestId, "done");
      } else if (checked === "failed") {
        shelf.failed(requestId, t`Couldn’t check that it’s you. Try again.`);
        announce(t`Couldn’t check that it’s you. Try again.`, { assertive: true, shownIn: "live-region" });
      }
      redraw();
    });
  };

  const said = useSaid(entries, name);
  const current = chat.autonomy.state === "set" ? chat.autonomy.level : undefined;
  if (entries.length === 0) return null;
  const lit = entries.find((e) => e.request.state === "open" && e.answered === undefined)?.request.requestId;

  return (
    <AskColumn onGrow={onGrow} onSize={() => rest.moved(Date.now())}>
      {entries.map((entry) => (
        <Animated.View key={entry.request.requestId} collapsable={false} exiting={swapExit(reduced ? 0 : distance.micro)}>
          <ActionApprovalCard
            ask={vaultAsk({
              request: entry.request,
              ...(entry.answered === undefined ? {} : { answered: entry.answered }),
              ...(entry.problem === undefined ? {} : { problem: entry.problem }),
              past: entry.request.state === "open" && entry.request.expires <= now,
              ...(current === undefined ? {} : { current }),
              name,
              now,
              os: OS,
              onYes: yes(entry),
              onNotNow: notNow(entry),
            })}
            fresh={entry.fresh}
            light={entry.request.requestId === lit ? "moving" : "still"}
            glass
            keep={`vault:${entry.request.requestId}`}
          />
        </Animated.View>
      ))}
      {/* Android and the web read this as it changes; iOS is told (useSaid) */}
      {Platform.OS === "ios" ? null : (
        <Text accessibilityLiveRegion="polite" aria-live="polite" style={styles.said}>
          {said}
        </Text>
      )}
    </AskColumn>
  );
}

/** What a screen reader hears: a request that arrived while the dock was up, and what became of each. */
function useSaid(entries: readonly VaultShelfCard[], name: string): string {
  const known = useRef(new Map<string, string | null>());
  const [said, setSaid] = useState("");
  const key = entries.map((e) => `${e.request.requestId}:${e.request.state}:${e.answered ?? ""}`).join("|");
  useEffect(() => {
    const lines: string[] = [];
    const next = new Map<string, string | null>();
    for (const entry of entries) {
      const outcome = vaultOutcome(entry.request, entry.answered);
      next.set(entry.request.requestId, outcome);
      const before = known.current.get(entry.request.requestId);
      const ask = vaultAsk({ request: entry.request, past: false, name, now: Date.now(), os: OS, onYes: noop, onNotNow: noop });
      // a level's title leaves the level to its row, so it is said with it
      const to = entry.request.ask.what === "autonomy" ? ` to ${LEVEL[entry.request.ask.level].title}` : "";
      if (before === undefined && entry.fresh && outcome === null) lines.push(`${ask.title}${to}.`);
      else if (outcome !== null && outcome !== before) lines.push(ask.receipts[outcome].text);
    }
    known.current = next;
    if (lines.length === 0) return;
    const line = lines.join(" ");
    setSaid(line);
    announce(line, { shownIn: "live-region" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, name]);
  return said;
}

const noop = () => undefined;

const styles = StyleSheet.create({
  said: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
});
