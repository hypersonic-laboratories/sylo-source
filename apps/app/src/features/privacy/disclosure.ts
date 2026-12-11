import { t } from "@lingui/core/macro";

/**
 * Who receives what you write: the ONE list. Computer use's setup and the Mac's own
 * "AI & your data" window read this file, so a provider added or dropped
 * is one edit here and the app can never name different recipients on two screens. It must match the privacy
 * policy and what the code does: docs/architecture's "Who can see what", the model calls and web search in
 * apps/edge/src/model (OpenRouter, zero data retention), and the backend's storage and sign-in email (apps/api).
 *
 *   AI_RECIPIENTS      every outside party that gets personal data, with what and why (the full page)
 *   SHARED_FOR_REPLIES the subset that gets what you WRITE
 *
 * Computer use on a Mac adds to what a recipient gets: its `onYourMac` line says what. It shows in the Mac's own window (setup, the
 * Settings tab and "AI & your data" there), and anywhere else only while the account has a Mac linked, since a request from the phone can
 * then use it (./macLine). `onYourPc` says the same of a Windows PC, which has none of a Mac's own apps. Both must match
 * docs/specs/device-host/v1.md, "What leaves the device".
 *
 * A connected account adds to it too: `fromAccounts` says what a recipient gets from the mail your Sylo reads in one. It shows on "AI & your
 * data" while the person has an account connected, and the connect sheet says the same before one is (features/onboarding/connect/view).
 * It must match docs/specs/connectors/v1.md, rule 29: a search lists messages, a read opens one.
 *
 * The notes your Sylo keeps about you (Mepedia) add to it as well: `fromNotes` says what a recipient gets of them. It shows wherever that
 * recipient is listed, for everyone: your Sylo may note something in any conversation, and reads its notes when it needs them for a reply
 * (the loop's `note list`), so it is true of every account whether or not Mepedia has been opened.
 *
 * So do the topics a person tells their Sylo to leave out of its notes (Mepedia → What Sylo keeps): `fromKeeping` says the recipient gets
 * them. They are written into your Sylo's instructions for every reply and every background task while the list holds any (the loop's
 * prompt, part `keeping`), so the line is true of every account that lists one, and says "if" for those that list none.
 *
 * App Store 5.1.2(i): name who the data goes to, and ask permission first. Google Play's Data safety
 * form is filled from the same facts.
 */
export type Recipient = {
  id: string;
  name: string;
  /** What it receives, and what it does with it, in a sentence a person would say. */
  what: string;
  /** Gets what you write; false: sign-in or hosting only. */
  receivesWhatYouWrite: boolean;
  /** With Computer use on a Mac: what it also gets from the Mac apps the person allows. */
  onYourMac?: string;
  /** With Computer use on a Windows PC: what it also gets from the apps and folders the person allows there. */
  onYourPc?: string;
  /** With an account connected (Settings → Connectors): what it also gets from that account. */
  fromAccounts?: string;
  /** What it also gets of the notes your Sylo keeps about you (Mepedia). */
  fromNotes?: string;
  /** What it also gets of the person's setting for what their Sylo keeps: the topics left out. */
  fromKeeping?: string;
};

/** Getters, so each sentence reads the language when a screen draws it, never at import. */
export const AI_RECIPIENTS: readonly Recipient[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    get what() {
      return t`Gets what Sylo needs to write each reply: your messages, the earlier ones it needs, photos you add, and the text of pages it reads for you. It passes them only to model hosts that keep none of it, for the model DeepSeek V4.1 Flash, and for gpt-oss-120b when that model can’t answer and to check the pages Sylo writes in Mepedia. No account id is sent with them. The one exception is a short video clip, which goes to MiniMax (below).`;
    },
    receivesWhatYouWrite: true,
    get fromNotes() {
      return t`It also gets the facts Sylo keeps about you, the ones in Mepedia, whenever Sylo reads them.`;
    },
    get fromKeeping() {
      return t`If you list topics for Sylo to leave out of its facts, it gets those topics too: they are sent with Sylo’s instructions.`;
    },
    get onYourMac() {
      return t`With Computer use on your Mac, it also gets what Sylo reads in the Mac apps and folders you allow, for each step Sylo takes there: the text in their windows, and the notes, events, emails, messages, contacts, files and tabs Sylo opens for you. Pictures of your windows stay on your Mac.`;
    },
    get onYourPc() {
      return t`With Computer use on your PC, it also gets what Sylo reads in the apps and folders you allow there, for each step Sylo takes: the text in their windows, and the files, notes and tabs Sylo opens for you. Pictures of your windows stay on your PC.`;
    },
    get fromAccounts() {
      return t`With an email account you connected, it also gets what Sylo reads there for you: the emails a search lists, and the ones it opens. The access to the account itself is never sent.`;
    },
  },
  {
    id: "openai",
    name: "OpenAI, through OpenRouter",
    get what() {
      return t`Turns your messages and notes into numbers (text-embedding-3-small) so Sylo can search them by meaning. Gets the text it indexes or searches for, and keeps none of it. No account id is sent with it.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "minimax",
    name: "MiniMax, through OpenRouter",
    get what() {
      return t`Makes the short video clips Sylo makes when you ask for one. Gets the words you ask for and, when you ask Sylo to bring a picture to life, that picture. No account id is sent with them. Unlike the model hosts above, it keeps the finished clip for a short while so Sylo can fetch it. The clip is then saved in your Files.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "groq",
    name: "Groq",
    get what() {
      return t`Writes down your voice messages. Gets the recording and any custom words you added, straight from Sylo and not through OpenRouter, and may keep the recording for up to 30 days. If Groq is busy, the recording goes to a model host that keeps none of it instead. No account id is sent with it.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "mistral",
    name: "Mistral, through OpenRouter",
    get what() {
      return t`Writes down your voice messages (Voxtral) whenever Groq doesn’t. Gets the recording, and keeps none of it. No account id is sent with it.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "pictures",
    name: "Microsoft and Google, through OpenRouter",
    get what() {
      return t`Make the pictures Sylo makes when you ask. Microsoft (MAI-Image) gets the words you ask for; Google (Gemini image) gets the words and any picture you ask Sylo to change or use. They keep none of it, and no account id is sent with them.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "exa",
    name: "Exa, through OpenRouter",
    get what() {
      return t`Gets the search questions Sylo writes when it needs current information. Nothing in them names you.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "composio",
    name: "Composio",
    get what() {
      return t`Holds your sign-in for an account you connect, such as Gmail or Google Calendar. Gets each request Sylo makes there and the answer, which can include the text of your emails and the title, time and guests of your events. It may keep them for up to a year. It knows you by a random id, not your name or email address.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "weather",
    name: "Open-Meteo",
    get what() {
      return t`Gives the weather when you ask for it and in your morning brief. Gets a town’s name or its coordinates, and nothing else. No account id is sent with it.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "places",
    name: "Photon (komoot)",
    get what() {
      return t`Finds where the places on a map in Sylo’s replies are, and places near you when you ask for them. Gets the addresses, or the kind of place with a point rounded to about 100 m, and nothing else. No account id is sent with them.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "wikipedia",
    name: "Wikipedia",
    get what() {
      return t`Gives a picture to a page in Mepedia about something public, such as a place or a book. Gets the page’s title, never one about a person, and nothing else.`;
    },
    receivesWhatYouWrite: true,
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    get what() {
      return t`Runs your Sylo. While it works, what it’s using is in memory on Cloudflare’s servers. While it sleeps, its state is sealed. Also sends your sign-in codes by email.`;
    },
    receivesWhatYouWrite: false,
  },
  {
    id: "railway",
    name: "Railway",
    get what() {
      return t`Stores your data for Sylo’s backend, only encrypted. The keys stay on your devices, so it can’t be opened there. Also keeps your email address and account details.`;
    },
    receivesWhatYouWrite: false,
  },
  {
    id: "firebase",
    name: "Google Firebase",
    get what() {
      return t`Delivers Sylo’s notifications to Android phones. Gets a code that names your phone, and each notification: a short fixed alert, or words sealed so it can’t read them. Nothing else.`;
    },
    receivesWhatYouWrite: false,
  },
];

export const SHARED_FOR_REPLIES: readonly Recipient[] = AI_RECIPIENTS.filter((r) => r.receivesWhatYouWrite);
