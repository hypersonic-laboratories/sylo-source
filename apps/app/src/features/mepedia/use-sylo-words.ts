import { withSyloName } from "@sylo/mepedia/seed";

import { useOnboarding } from "@/state/onboarding";

/** Words as drawn: where they speak of "Your Sylo" by the label its facts are kept under, its given name stands. Follows a rename. */
export function useSyloWords(): (words: string) => string {
  const sylo = useOnboarding((s) => s.agentName);
  return (words) => withSyloName(words, sylo);
}
