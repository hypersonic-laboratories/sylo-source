// The line a task that failed shows, on its card and its row: the account's limit that stopped it when your Sylo said which (client protocol, rule 507), so the card
// says what the chat says; else that it couldn't finish.

import { t } from "@lingui/core/macro";

export function failedWords(run: { readonly limit?: "sparks_out" | "day_limit" }): string {
  if (run.limit === "sparks_out") return t`I ran out of this week’s Sparks`;
  if (run.limit === "day_limit") return t`I reached my limit for today`;
  return t`I couldn’t finish this`;
}
