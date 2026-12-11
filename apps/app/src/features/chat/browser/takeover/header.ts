/** What a takeover's header says under its title: which browser this is, then (watching) where it stands and the page's site. */
/** Fixed, never built from the Sylo's name: that comes from the cloud, and the sealed line must not be imitable by it. */
import { t } from "@lingui/core/macro";

export const syloBrowser = (): string => t`Sylo’s Browser`;

/**
 * Which browser this is, drawn from what the device verified and never from the cloud's words: the person's own Chrome, sealed to the key of the grant
 * they made ("Sealed · Chrome on Mac"); the same Chrome by the name this device holds for it before a sealed stream has started, and when none will
 * (`chrome`, "Chrome on Mac" or "Your Chrome"); or the cloud's own browser, which only a task that never ran in a Chrome of the person's falls back to.
 */
export function browserLine({ sealedTo, chrome, unnamed }: { sealedTo: string | undefined; chrome: string | undefined; unnamed?: string | undefined }): string {
  return sealedTo !== undefined ? t`Sealed · Chrome on ${sealedTo}` : (chrome ?? unnamed ?? syloBrowser());
}

/** The pieces of the header's second line for a task in the person's own Chrome, so a narrow header can keep the device phrase whole and shorten the site. */
export interface HeaderParts {
  /** The device phrase the person sees ("Chrome on Mac"), never cut. */
  readonly device: string;
  /** Verified sealed to that Chrome's key (the lock beside the device phrase; "Sealed" for a screen reader). */
  readonly sealed: boolean;
  /** The page's site; cut first, at its end. */
  readonly site: string;
  /** Where the task stands ("Working", "Needs you"); empty while the person drives, when the title says it. */
  readonly stands: string;
}

/**
 * The header's second line. Driving, its right is the Hand back pill and the line is short: the device the task runs on, then the page's own domain (the
 * title's "You have control" over the same picture already says the rest). Watching, a person's own Chrome reads as one line, "Chrome on Mac on bbc.com",
 * then where the task stands (the card's own word, "Needs you", for a task that waits on them). The cloud's own browser leads with the site, as before, and is named
 * only where it has no site yet.
 */
export function headerParts({
  sealedTo,
  chrome,
  driving,
  domain,
  status,
}: {
  sealedTo: string | undefined;
  chrome: string | undefined;
  driving: boolean;
  domain: string;
  status: string;
}): HeaderParts | undefined {
  if (sealedTo === undefined && chrome === undefined) return undefined;
  const device = sealedTo !== undefined ? t`Chrome on ${sealedTo}` : (chrome ?? "");
  const stands = driving ? "" : status === t`Waiting for you` ? t`Needs you` : status;
  return { device, sealed: sealedTo !== undefined, site: domain, stands };
}

/** The line as plain words (a screen reader's, and the wide panel's), from the same parts. */
export function partsText(parts: HeaderParts): string {
  const site = parts.site ? ` on ${parts.site}` : "";
  const stands = parts.stands ? ` · ${parts.stands}` : "";
  return `${parts.sealed ? "Sealed · " : ""}${parts.device}${site}${stands}`;
}

export function headerSub({
  sealedTo,
  chrome,
  vaultLine,
  driving,
  domain,
  status,
  unnamed,
  task,
}: {
  sealedTo: string | undefined;
  chrome: string | undefined;
  /** What a Vault step says while it waits on a device that holds the Vault (cards/browser/vault-step.ts, the one place that words it); none for any other task. */
  vaultLine: string | undefined;
  driving: boolean;
  domain: string;
  status: string;
  /** What a browser whose place is not known is called where it has no site ("The browser"), in place of Sylo's own browser's fixed name. */
  unnamed?: string | undefined;
  /**
   * The task's own title: while the person holds a task of the cloud's browser, the line names it ("Book flights · aircanada.com"), so the Hand back beside it says which
   * task it gives back when more than one is open. A task in their own Chrome keeps the device phrase, which only the device may word.
   */
  task?: string | undefined;
}): string {
  if (vaultLine !== undefined && !driving) return vaultLine;
  const parts = headerParts({ sealedTo, chrome, driving, domain, status });
  if (parts !== undefined) return partsText(parts);
  const fallback = unnamed ?? syloBrowser();
  if (driving) {
    const named = task === undefined || task.trim() === "" ? undefined : task.trim();
    return named === undefined ? domain || fallback : domain ? `${named} · ${domain}` : named;
  }
  return `${domain || fallback} · ${status}`;
}
