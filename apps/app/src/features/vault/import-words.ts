import { plural, t } from "@lingui/core/macro";
import type { ImportProgress, ImportReport } from "@/core/vault/vault-core";
import { i18n } from "@/i18n";
import type { ImportResult } from "./store";

const num = (n: number): string => i18n.number(n);

/** How far an import is, for the line under its button: the file being read, then the records being saved. */
export function importProgressWords(progress: ImportProgress | undefined): string {
  if (progress?.stage !== "saving") {
    return t`Reading your file…`;
  }
  const saved = num(progress.saved);
  const total = num(progress.total);
  return t`Saving ${saved} of ${total}…`;
}

/** An import's counts, in the words the Vault shows under its button: what was kept, then each reason something was left out. */
export function importWords(report: ImportReport, erase?: () => Promise<boolean>, keepFile?: boolean): ImportResult {
  const { counts, unsaved } = report;
  if (report.stopped) {
    // Stopped by the person: what was saved stays, and the same file again skips it (a re-import compares by value).
    const saved = num(report.records - unsaved - report.unsavedCodes);
    const records = num(report.records);
    return {
      ok: true,
      kept: t`Stopped after saving ${saved} of ${records}.`,
      leftOut: [t`Import the same file again to add the rest: what is already saved is skipped`, t`Keep the export file: it still holds the rest`],
    };
  }
  const logins = (n: number) => plural(n, { one: "# login", other: "# logins" });
  const codes = (n: number) => plural(n, { one: "# authenticator code", other: "# authenticator codes" });
  // A login can come with no password; saying how many means a login that lost its password in a file is noticed rather than trusted.
  const keptLogins = logins(counts.logins);
  const keptCodes = codes(counts.codes);
  const noPassword = num(counts.noPassword);
  const withBare = counts.noPassword > 0 ? t`${keptLogins} (${noPassword} with no password)` : keptLogins;
  const keptWords = counts.codes > 0 ? t`${withBare} and ${keptCodes}` : withBare;
  // Every entry of the file is in one of the counts below, so the person can add them up to the total they are told first.
  const read = plural(counts.rows, { one: "Read # entry.", other: "Read # entries." });
  const added =
    counts.restored > 0
      ? plural(counts.restored, { one: "Added # password to logins you already had.", other: "Added # passwords to logins you already had." })
      : "";
  // The file gave more than one password for a site and username: the others are kept as logins of their own, and said, so none is lost unseen.
  const second =
    counts.secondPassword > 0
      ? plural(counts.secondPassword, {
          one: "# login has a second password for the same site and username, kept as a login of its own.",
          other: "# logins have a second password for the same site and username, kept as logins of their own.",
        })
      : "";
  // A login the file repeats with a note added, or with another note, is kept as a login of its own too, and said.
  const note =
    counts.secondNote > 0
      ? plural(counts.secondNote, {
          one: "# login is a second login for a site and username you already had, with another note, kept as a login of its own.",
          other: "# logins are a second login for a site and username you already had, with another note, kept as logins of their own.",
        })
      : "";
  const kept = [read, t`Kept ${keptWords}.`, added, second, note].filter((part) => part !== "").join(" ");
  const repeats = counts.repeated + counts.merged;
  const merged = num(counts.merged);
  const repeatsLine = plural(repeats, { one: "# entry repeats a login from this file", other: "# entries repeat a login from this file" });
  const leftOut = [
    // The Vault's own, from before the import: never a row of this file repeating another.
    counts.duplicate > 0 ? plural(counts.duplicate, { one: "# login was already in your Vault", other: "# logins were already in your Vault" }) : "",
    // A row that repeats a login this file made is in that login, not a login of its own: said once, with how many of them added something to it.
    repeats > 0 ? (counts.merged > 0 ? t`${repeatsLine} (${merged} added something to it)` : repeatsLine) : "",
    counts.neverFill > 0
      ? plural(counts.neverFill, { one: "# login is for sites nothing is filled on", other: "# logins are for sites nothing is filled on" })
      : "",
    counts.notWebsite > 0 ? plural(counts.notWebsite, { one: "# entry isn’t for a website", other: "# entries aren’t for a website" }) : "",
    counts.unreadable > 0 ? plural(counts.unreadable, { one: "# entry couldn’t be read", other: "# entries couldn’t be read" }) : "",
    counts.codesSkipped > 0
      ? plural(counts.codesSkipped, {
          one: "# authenticator key for logins you already had wasn’t added",
          other: "# authenticator keys for logins you already had weren’t added",
        })
      : "",
    counts.codesUnreadable > 0
      ? plural(counts.codesUnreadable, { one: "# authenticator key couldn’t be read", other: "# authenticator keys couldn’t be read" })
      : "",
    counts.other > 0 ? plural(counts.other, { one: "# note or card was left out", other: "# notes or cards were left out" }) : "",
    counts.fields > 0
      ? plural(counts.fields, { one: "# extra field on your logins wasn’t imported", other: "# extra fields on your logins weren’t imported" })
      : "",
    // The Vault logins that couldn't be opened are not compared with the file: its rows for them were kept as logins of their own.
    counts.heldUnreadable > 0
      ? plural(counts.heldUnreadable, {
          one: "# login in your Vault couldn’t be opened, so the file’s rows for it were kept as new logins",
          other: "# logins in your Vault couldn’t be opened, so the file’s rows for them were kept as new logins",
        })
      : "",
    unsaved > 0
      ? plural(unsaved, { one: "# login couldn’t be saved: import again to try it", other: "# logins couldn’t be saved: import again to try them" })
      : "",
    report.unsavedCodes > 0
      ? plural(report.unsavedCodes, {
          one: "# authenticator code couldn’t be saved: import again to try it",
          other: "# authenticator codes couldn’t be saved: import again to try them",
        })
      : "",
    // On a computer the file stays where the person keeps it, and when it holds something the Vault doesn't, it is the only copy.
    keepFile ? t`Keep the export file: it still holds what was left out` : "",
  ].filter((line) => line !== "");
  return { ok: true, kept, leftOut, ...(erase ? { erase } : {}) };
}
