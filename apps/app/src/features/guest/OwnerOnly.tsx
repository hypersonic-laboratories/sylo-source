import type { ReactNode } from "react";
import { useGuest } from "@/core/guest";

/**
 * What stands over every page and is the owner's own: their call and player, a purchase waiting on them, the Terms they agree to, a finished task's banner. The
 * account is theirs and a guest's page hears all of it, but it shows Code alone (core/guest.ts), so none of this is mounted there.
 */
export function OwnerOnly({ children }: { children: ReactNode }) {
  return useGuest() ? null : children;
}
