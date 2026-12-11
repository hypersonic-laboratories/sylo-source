import { t } from "@lingui/core/macro";

/**
 * How a provider is named beside its account: whose page the sign-in is, what it covers, and which group of the Connectors list it sits
 * in. Words only: its logo is ./logos. The letter and ink are the plate of a provider with no logo (one this build doesn't know yet): its
 * own first letter in a quiet ink.
 */
/** The groups of Connectors' list, in the order the page shows them. */
export type ProviderGroup = "mail" | "calendar" | "files" | "notes" | "code" | "more";

export const GROUP_TITLES: Readonly<Record<ProviderGroup, string>> = {
  get mail() {
    return t`Email`;
  },
  get calendar() {
    return t`Calendar`;
  },
  get files() {
    return t`Files and documents`;
  },
  get notes() {
    return t`Notes and to-dos`;
  },
  get code() {
    return t`Code`;
  },
  get more() {
    return t`More apps`;
  },
};

export const GROUP_ORDER: readonly ProviderGroup[] = ["mail", "calendar", "files", "notes", "code", "more"];

export type ProviderLook = {
  /** Where it sits in the list. */
  group: ProviderGroup;
  /** Whose sign-in page opens ("Google"). */
  company: string;
  /** What it covers, under its name ("Gmail and Google Workspace"). */
  covers: string;
  letter: string;
  ink: string;
  /** What the person picks on the provider's page for your Sylo to see, such as Notion's pages; more is shared by connecting again. */
  picks?: "pages";
  /** Where it stands among the connectors Available features: lower first, absent for one that is never featured. */
  feature?: number;
};

const LOOKS: Readonly<Record<string, ProviderLook>> = {
  gmail: {
    group: "mail",
    company: "Google",
    get covers() {
      return t`Gmail and Google Workspace`;
    },
    letter: "G",
    ink: "#D93025",
  },
  outlook: {
    group: "mail",
    company: "Microsoft",
    get covers() {
      return t`Outlook.com and Microsoft 365`;
    },
    letter: "O",
    ink: "#0F6CBD",
  },
  "google-calendar": {
    group: "calendar",
    company: "Google",
    get covers() {
      return t`Your Google calendars`;
    },
    letter: "C",
    ink: "#1967D2",
    feature: 2,
  },
  "google-drive": {
    group: "files",
    company: "Google",
    get covers() {
      return t`Files in your Google Drive`;
    },
    letter: "D",
    ink: "#188038",
    feature: 1,
  },
  "google-docs": {
    group: "files",
    company: "Google",
    get covers() {
      return t`Your Google documents`;
    },
    letter: "D",
    ink: "#1A73E8",
  },
  "google-sheets": {
    group: "files",
    company: "Google",
    get covers() {
      return t`Your Google spreadsheets`;
    },
    letter: "S",
    ink: "#188038",
    feature: 9,
  },
  "google-tasks": {
    group: "notes",
    company: "Google",
    get covers() {
      return t`Your Google to-do lists`;
    },
    letter: "T",
    ink: "#1967D2",
  },
  onedrive: {
    group: "files",
    company: "Microsoft",
    get covers() {
      return t`Files in your OneDrive`;
    },
    letter: "O",
    ink: "#0364B8",
    feature: 8,
  },
  notion: {
    group: "notes",
    company: "Notion",
    get covers() {
      return t`The pages you choose to share`;
    },
    letter: "N",
    ink: "#191919",
    feature: 4,
    picks: "pages",
  },
  dropbox: {
    group: "files",
    company: "Dropbox",
    get covers() {
      return t`Files in your Dropbox`;
    },
    letter: "D",
    ink: "#0061FE",
    feature: 6,
  },
  todoist: {
    group: "notes",
    company: "Todoist",
    get covers() {
      return t`Your to-dos and projects`;
    },
    letter: "T",
    ink: "#DC4C3E",
    feature: 7,
  },
  slack: {
    group: "more",
    company: "Slack",
    get covers() {
      return t`Your Slack channels and messages`;
    },
    letter: "S",
    ink: "#4A154B",
    feature: 3,
  },
  github: {
    group: "code",
    company: "GitHub",
    get covers() {
      return t`Your repositories and issues`;
    },
    letter: "G",
    ink: "#24292F",
    feature: 5,
  },
};

const QUIET_INK = "#3C3C43";

export function lookOf(provider: string, name: string = provider, backend?: "native" | "composio"): ProviderLook {
  const look = LOOKS[provider] ?? {
    group: "more",
    company: name,
    covers: "",
    letter: name.trim().charAt(0).toUpperCase() || "?",
    ink: QUIET_INK,
  };
  // Notion's own sign-in (connectors spec, rule 111) gives your Sylo whatever the person can open there: no pages are picked on its page.
  if (provider === "notion" && backend === "native") {
    const { picks: _picks, ...rest } = look;
    return {
      ...rest,
      get covers() {
        return t`Everything you can open in Notion`;
      },
    };
  }
  return look;
}
