/**
 * The one place a stored document or picture title is cleaned for the person. An earlier Sylo cut a long title on a code point ("…cozy and frien", exactly
 * 120 of them); `shownRef` (client protocol, rule 428) shows such a title cut at its last word with a closing "…". Every reference reaches the app through the
 * chat store (the live connection's step, and the chat the last launch kept), so mapping the events there means each consumer reads the clean title: the
 * Library, a card, the reader, a screen reader's label, a picture's alt text and a saved file's name. Display only: the wire and the Sylo's record stay as they are.
 */
import { type ArtifactRef, shownRef } from "@sylo/protocol/client/artifacts";
import type { ChatEvent } from "@sylo/protocol/client/session";

/** `refs` with each title shown, the same array when none changed (a screen that compares by identity sees nothing new). */
function shownRefs<Refs extends readonly ArtifactRef[]>(refs: Refs): Refs {
  const mapped = refs.map(shownRef);
  return (mapped.some((ref, i) => ref !== refs[i]) ? mapped : refs) as unknown as Refs;
}

type MessageEvent = Extract<ChatEvent, { readonly kind: "message" }>;
type AroundEvent = Extract<ChatEvent, { readonly kind: "messages_around"; readonly outcome: "answered" }>;

function shownMessage(event: MessageEvent): ChatEvent {
  const { message } = event;
  if (message.from !== "sylo" || message.artifacts === undefined) {
    return event;
  }
  const artifacts = shownRefs(message.artifacts);
  return artifacts === message.artifacts ? event : { ...event, message: { ...message, artifacts } };
}

function shownAround(event: AroundEvent): ChatEvent {
  const messages = event.page.messages.map((message) => {
    if (message.from !== "sylo" || message.artifacts === undefined) {
      return message;
    }
    const artifacts = shownRefs(message.artifacts);
    return artifacts === message.artifacts ? message : { ...message, artifacts };
  });
  return messages.some((message, i) => message !== event.page.messages[i]) ? { ...event, page: { ...event.page, messages } } : event;
}

/** One event with every reference it carries shown; the event itself when it carries none or none changed. */
export function shownEvent(event: ChatEvent): ChatEvent {
  switch (event.kind) {
    case "message":
      return shownMessage(event);
    case "messages_around":
      return event.outcome === "answered" ? shownAround(event) : event;
    case "artifact": {
      const artifact = shownRef(event.artifact);
      return artifact === event.artifact ? event : { ...event, artifact };
    }
    case "artifacts_page": {
      if (event.outcome !== "answered") {
        return event;
      }
      const artifacts = shownRefs(event.artifacts);
      return artifacts === event.artifacts ? event : { ...event, artifacts };
    }
    case "artifact_result": {
      if (event.artifact === undefined) {
        return event;
      }
      const artifact = shownRef(event.artifact);
      return artifact === event.artifact ? event : { ...event, artifact };
    }
    default:
      return event;
  }
}

/** The events with every reference shown; the same array when none changed. */
export function shownEvents(events: readonly ChatEvent[]): readonly ChatEvent[] {
  const mapped = events.map(shownEvent);
  return mapped.some((event, i) => event !== events[i]) ? mapped : events;
}

/** A step with its events shown: the one place a stored title is cleaned, before any screen, listener or the kept chat sees a reference (the chat store's `#stepped`). */
export function shownStep<S extends { readonly events: readonly ChatEvent[] }>(step: S): S {
  const events = shownEvents(step.events);
  return events === step.events ? step : { ...step, events };
}
