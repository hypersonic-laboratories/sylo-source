import { useMemo } from "react";

import { useOnboarding } from "@/state/onboarding";

import type { OwnNames } from "./own-names";

/** The names held now, trimmed. Reactive: a rename anywhere in the app redraws what reads this. */
export function useOwnNames(): OwnNames {
  const person = useOnboarding((s) => s.personName?.trim() ?? "");
  const sylo = useOnboarding((s) => s.agentName.trim());
  return useMemo(() => ({ person, sylo }), [person, sylo]);
}
