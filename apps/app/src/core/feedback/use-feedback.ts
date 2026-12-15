// The report sender for the signed-in session (./feedback.ts), and the bytes of a screenshot the person chose. What the app is comes from the
// developer screen's own reading of it, at the moment an issue goes.
import { File } from "expo-file-system";
import { Platform } from "react-native";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { Endpoints } from "../config/endpoints.ts";
import type { FetchFn } from "../device/enroll.ts";
import { buildFacts } from "../diagnostics/build-facts.ts";
import { readBuild } from "../diagnostics/build-source.ts";
import { buildOf, type FeedbackSender, feedbackSender } from "./feedback.ts";

/**
 * The sender while someone is signed in to a backend, or undefined (no backend, nobody signed in). `send` is how a report goes out: the
 * platform's fetch unless given (a pinned install's gate, which proves the server before each report).
 */
export function feedbackSenderOf(
  h: Hooks,
  endpoints: Endpoints | undefined,
  sessions: SessionTokenSource | undefined,
  send?: FetchFn,
): FeedbackSender | undefined {
  return h.memo(() => {
    const origin = endpoints?.apiOrigin;
    if (endpoints === undefined || origin === undefined || sessions === undefined) {
      return undefined;
    }
    return feedbackSender({
      origin,
      backendToken: () => sessions.backendToken(),
      build: () => buildOf(buildFacts(readBuild(endpoints.env, endpoints.connectUrl))),
      ...(send === undefined ? {} : { fetch: send }),
    });
  }, [endpoints, sessions, send]);
}

export const useFeedbackSender = (...rest: Rest<typeof feedbackSenderOf>): ReturnType<typeof feedbackSenderOf> => feedbackSenderOf(reactHooks, ...rest);

/** A picked image's bytes: on a phone, the copy the picker made in the app's cache; on the web, the file the browser handed over. */
export async function imageBytes(uri: string): Promise<Uint8Array> {
  if (Platform.OS === "web") {
    return new Uint8Array(await (await fetch(uri)).arrayBuffer());
  }
  return new File(uri).bytes();
}
