// How a sign-in code reaches the person: in an email where the deployment has a sender, and on a standalone server with none, as one plain line
// in the server's own output, which its owner reads (backend API spec, rule 228).
//
// That line is the one exception to content-free logs (AGENTS.md, "Logs are content-free"): it holds the address and the code, so the owner can
// tell two people's codes apart. It is written to standard error, outside the structured log on standard output, and never to an error tracker.
// The printer is built only from a `Standalone`, which `loadConfig` alone makes and only for `SYLO_ENV=standalone`, so no other deployment can
// print a code, whatever else is set.
import { shownLetterCode } from "@sylo/protocol/api/auth";
import type { Config, Standalone } from "../config.ts";
import type { EmailLanguage } from "../mail/language.ts";
import { CODE_MINUTES, signInEmail } from "../mail/templates.ts";
import type { EmailSender, SendResult } from "./email.ts";

/** Gives a person their sign-in code, as it is kept: `deliver` ends as an email's send does. The challenge never reaches it. */
export interface CodeDelivery {
  deliver(to: string, code: string, language: EmailLanguage): Promise<SendResult>;
}

/**
 * The deployment's way to give a code: the sender where one is set, the printer on a standalone server with none, and none anywhere else, where
 * email sign-in then answers `email_unavailable`. A standalone server's letters are shown in two groups of four, and every other deployment's
 * digits as they are. `write` takes each printed line whole, its newline included.
 */
export function codeDelivery(config: Pick<Config, "standalone">, email: EmailSender | undefined, write: (line: string) => void): CodeDelivery | undefined {
  const shown = config.standalone === undefined ? (code: string) => code : shownLetterCode;
  if (email !== undefined) {
    return { deliver: (to, code, language) => email.send({ to, ...signInEmail(shown(code), language) }) };
  }
  return config.standalone === undefined ? undefined : printedCodes(config.standalone, write);
}

/** The line a standalone server with no sender writes for a code. Both parts are printable ASCII: the address passed the sign-in form's check. */
export function printedCodeLine(to: string, code: string): string {
  return `Sylo sign-in code for ${to}: ${code} (it works once, for ${CODE_MINUTES} minutes)\n`;
}

// Takes the standalone server's settings only as proof of where it runs: there is nothing else to read from them.
function printedCodes(_standalone: Standalone, write: (line: string) => void): CodeDelivery {
  return {
    deliver: (to, code) => {
      write(printedCodeLine(to, shownLetterCode(code)));
      return Promise.resolve("sent");
    },
  };
}
