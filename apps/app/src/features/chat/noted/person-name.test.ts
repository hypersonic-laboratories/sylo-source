// The name a chip is matched against comes from the session's profile first, so a companion web session or a fresh install, which keep no onboarding name,
// still send the person's own name to their own page.
import { afterEach, describe, expect, it } from "vitest";

import { useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";
import { personNameNow } from "./person-name";
import { subjectHref, YOU_HREF } from "./subjects";

const profile = (personName: string | undefined) =>
  ({ character: "hedgehog", name: "Sylo", isHeld: true, ...(personName === undefined ? {} : { personName }) }) as never;

describe("personNameNow", () => {
  afterEach(() => {
    useSession.setState({ profile: undefined });
    useOnboarding.setState({ personName: undefined });
  });

  it("opens the own page from a chip with the person's name when onboarding holds no name", () => {
    useOnboarding.setState({ personName: null });
    useSession.setState({ profile: profile("Jack Kim") });
    for (const chip of ["Jack", "Jack Kim"]) {
      expect(subjectHref(chip, () => "x", personNameNow())).toBe(YOU_HREF);
    }
    expect(subjectHref("Medlyn", () => "x", personNameNow())).not.toBe(YOU_HREF);
  });

  it("falls back to the onboarding name, and is none when neither holds one", () => {
    useOnboarding.setState({ personName: "Mira" });
    expect(personNameNow()).toBe("Mira");
    useOnboarding.setState({ personName: null });
    expect(personNameNow()).toBeUndefined();
  });
});
