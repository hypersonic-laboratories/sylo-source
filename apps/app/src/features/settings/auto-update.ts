/**
 * "Update automatically", in Settings → About on the computer that hosts your Sylo, a Mac or a PC, and nowhere else: that computer installs
 * the app's updates by itself, when nobody is using your Sylo (home spec, rule 49), unless the person turns this off. Every other device
 * updates on the person's Restart. The switch shows only where `home_status` gives its `update` member, which a computer sends only while it
 * hosts, with or without backups (a PC keeps none).
 */
import { t } from "@lingui/core/macro";
import type { HomeStatus, SwitchAnswer } from "@/core/desktop/home-commands";

// getters: read when drawn, so a change of language shows
export const AUTO_UPDATE = {
  get title() {
    return t`Update automatically`;
  },
  get line() {
    return t`When nobody’s using your Sylo.`;
  },
  get failed() {
    return t`Couldn’t change this just now. Try again.`;
  },
};

/** The switch as this computer's home says it is, or undefined where it isn't shown: no host here, or no answer. */
export function autoUpdateOf(status: HomeStatus | undefined): boolean | undefined {
  return status?.ok === true ? status.update?.auto : undefined;
}

/** What the switch shows after the person turned it to `asked` and the Mac answered: the new value, or the old one with a line. */
export function autoUpdateAfter(was: boolean, asked: boolean, answer: SwitchAnswer): { readonly on: boolean; readonly failed: boolean } {
  return answer.ok ? { on: asked, failed: false } : { on: was, failed: true };
}
