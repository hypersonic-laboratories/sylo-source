/**
 * The frame a thread's rows are drawn in: its scope (./thread-scope), and, for a thread that is not trusted, the link opener that takes a web
 * address on a tap (./ui/AskBeforeOpening). A thread of another kind draws itself through this, never through `ThreadScope` alone, so the scope's `trusted: false` is
 * never half applied: the rows leave its words as words, and its links open only as web addresses.
 */
import type { ReactNode } from "react";

import { ThreadScope, type ThreadScopeValue } from "./thread-scope";
import { AskBeforeOpening } from "./ui/AskBeforeOpening";

export function ThreadFrame({ value, children }: { value: ThreadScopeValue; children: ReactNode }) {
  const rows = <ThreadScope value={value}>{children}</ThreadScope>;
  return value.trusted ? rows : <AskBeforeOpening openFile={value.openFile}>{rows}</AskBeforeOpening>;
}
