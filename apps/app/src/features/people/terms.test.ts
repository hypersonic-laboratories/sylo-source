// The updated Terms, once: who is asked, what is recorded where, and that a person who continued is never asked again, on this device or
// another of theirs. A stand-in people backend keeps the record as the backend does (rule 185: an older version changes nothing).

import { UNCENSORED_TERMS_SINCE } from "@sylo/protocol/client/uncensored";
import { beforeEach, describe, expect, it } from "vitest";
import type { PeopleBackend } from "@/core/people/backend";
import { TERMS_VERSION } from "@/features/privacy/terms";
import { acceptTerms, checkTerms, claimTermsAsk, forgetTermsAsked, type TermsLocal, termsStep, ZERO_TOLERANCE_LINE } from "./terms";

const NOW = "2026-11-19";
const OLD = "2026-10-17";

function device(accepted: string | null): TermsLocal & { version: string | null } {
  const local = {
    version: accepted,
    accepted: () => local.version,
    keep: (version: string) => {
      local.version = version;
    },
  };
  return local;
}

function backend(recorded: string | null, { reachable = true } = {}) {
  const sent: string[] = [];
  const state = { recorded };
  const people: Pick<PeopleBackend, "standing" | "recordTerms"> = {
    standing: async () =>
      reachable
        ? { ok: true, value: { restricted: false, ...(state.recorded === null ? {} : { terms: { version: state.recorded, at: 1 } }) } }
        : { ok: false, reason: "network" },
    recordTerms: async (version) => {
      sent.push(version);
      if (!reachable) return { ok: false, reason: "network" };
      if (state.recorded === null || state.recorded < version) state.recorded = version;
      return { ok: true, value: { version: state.recorded, at: 2 } };
    },
  };
  return { people, sent, state };
}

beforeEach(() => forgetTermsAsked());

describe("the step", () => {
  it("asks only when neither this device nor the backend holds the current version", () => {
    expect(termsStep({ local: OLD, backend: OLD, current: NOW })).toBe("ask");
    expect(termsStep({ local: null, backend: null, current: NOW })).toBe("ask");
    expect(termsStep({ local: OLD, backend: "unknown", current: NOW })).toBe("ask");
    expect(termsStep({ local: OLD, backend: NOW, current: NOW })).toBe("adopt");
    expect(termsStep({ local: NOW, backend: OLD, current: NOW })).toBe("record");
    expect(termsStep({ local: NOW, backend: null, current: NOW })).toBe("record");
    expect(termsStep({ local: NOW, backend: NOW, current: NOW })).toBe("done");
    expect(termsStep({ local: NOW, backend: "unknown", current: NOW })).toBe("done");
    // a newer version than the app's own, from a newer build on another device, counts as accepted
    expect(termsStep({ local: "2027-01-01", backend: "2027-01-01", current: NOW })).toBe("done");
  });
});

describe("once", () => {
  it("asks a person who accepted an older version, and after Continue never again, here or after a relaunch", async () => {
    const here = device(OLD);
    const stand = backend(OLD);
    expect(await checkTerms(stand.people, here, NOW)).toBe(true);
    expect(await acceptTerms(stand.people, here, NOW)).toBe(true);
    expect(here.version).toBe(NOW);
    expect(stand.state.recorded).toBe(NOW);
    // the next launch
    forgetTermsAsked();
    expect(await checkTerms(stand.people, here, NOW)).toBe(false);
    expect(stand.sent).toEqual([NOW]);
  });

  it("asks at most once while the app runs, even when the sheet was put away without Continue", async () => {
    const here = device(OLD);
    const stand = backend(OLD);
    expect(await checkTerms(stand.people, here, NOW)).toBe(true);
    // the host shows the sheet and takes the run's ask
    expect(claimTermsAsk()).toBe(true);
    expect(await checkTerms(stand.people, here, NOW)).toBe(false);
    expect(claimTermsAsk()).toBe(false);
    // put away, it comes back at the next launch, since nothing was accepted
    forgetTermsAsked();
    expect(await checkTerms(stand.people, here, NOW)).toBe(true);
    expect(stand.sent).toEqual([]);
  });

  it("doesn't use up the run's ask on a check whose answer was dropped (the session's people source made again while it waited)", async () => {
    const here = device(OLD);
    const stand = backend(OLD);
    // the first check answers after its host's effect was put away: nothing is shown, nothing claimed
    expect(await checkTerms(stand.people, here, NOW)).toBe(true);
    // the next one, from the source made again, still asks, and that one is shown
    expect(await checkTerms(stand.people, here, NOW)).toBe(true);
    expect(claimTermsAsk()).toBe(true);
    expect(await checkTerms(stand.people, here, NOW)).toBe(false);
  });

  it("doesn't ask on a device of a person who accepted on another, and keeps the version here", async () => {
    const here = device(OLD);
    const stand = backend(NOW);
    expect(await checkTerms(stand.people, here, NOW)).toBe(false);
    expect(here.version).toBe(NOW);
    expect(stand.sent).toEqual([]);
  });

  it("never asks someone who just signed in, and sends the version their sign-in recorded", async () => {
    const here = device(NOW);
    const stand = backend(null);
    expect(await checkTerms(stand.people, here, NOW)).toBe(false);
    expect(stand.sent).toEqual([NOW]);
    expect(stand.state.recorded).toBe(NOW);
  });

  it("keeps Continue on the device when the backend can't be reached, and sends it at the next launch without asking", async () => {
    const here = device(OLD);
    const offline = backend(OLD, { reachable: false });
    expect(await checkTerms(offline.people, here, NOW)).toBe(true);
    expect(await acceptTerms(offline.people, here, NOW)).toBe(false);
    expect(here.version).toBe(NOW);
    forgetTermsAsked();
    const online = backend(OLD);
    expect(await checkTerms(online.people, here, NOW)).toBe(false);
    expect(online.sent).toEqual([NOW]);
  });

  it("still records for the next person who signs in during the same run", async () => {
    const first = backend(OLD);
    expect(await checkTerms(first.people, device(OLD), NOW)).toBe(true);
    expect(claimTermsAsk()).toBe(true);
    // a second account signs in without a relaunch: nothing to ask, but its record is sent
    const second = backend(null);
    expect(await checkTerms(second.people, device(NOW), NOW)).toBe(false);
    expect(second.sent).toEqual([NOW]);
  });
});

describe("the words and the version", () => {
  it("carries the zero-tolerance line, and a version that is a day", () => {
    expect(ZERO_TOLERANCE_LINE()).toBe("Sylo has zero tolerance for abusive or objectionable content and for people who post it.");
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(TERMS_VERSION > OLD).toBe(true);
  });
});

describe("Uncensored mode's section of the Terms", () => {
  it("is never newer than the Terms the app shows, or nobody could accept it", () => {
    expect(UNCENSORED_TERMS_SINCE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(UNCENSORED_TERMS_SINCE <= TERMS_VERSION).toBe(true);
  });
});
