import { t } from "@lingui/core/macro";
import { isPinned } from "@/core/server/pinned";

// The words of the consent screen (App Store 5.1.1(i) and 5.1.2(i)): what is sent, who gets it, and the two answers, in one place so a test reads what
// the person is told. The recipients come from features/privacy/disclosure, the one list; `sentTo` names each company on it.
export const CONSENT = {
  get eyebrow() {
    return t`Before we start`;
  },
  get title() {
    return t`What your Sylo shares to help you`;
  },
  get lede() {
    return t`To do what you ask, your Sylo sends some of what you share to the services below, including for routines and tasks it runs for you. These are the only services that receive it.`;
  },
  get sentTitle() {
    return t`What is sent`;
  },
  get sent(): readonly string[] {
    return [
      t`The messages you write to your Sylo`,
      t`Files and photos you share in the chat`,
      t`Voice notes you record`,
      t`Data from accounts you connect, such as emails or events, when your Sylo reads them for you`,
      t`Notes your Sylo keeps about you, including memories you bring in from other AIs`,
      t`Pages your Sylo reads for you on the web`,
      t`Pictures you ask it to make or change`,
      t`Places you ask about, and your town for the weather`,
    ];
  },
  get sentTo() {
    if (isPinned()) {
      return t`It goes to your server, and to the AI services and other services your server is set up with.`;
    }
    return t`Sent to: OpenRouter and its model hosts, OpenAI, MiniMax, Groq, Mistral, Microsoft, Google, Exa, Composio, Open-Meteo, Photon and Wikipedia.`;
  },
  get recipientsTitle() {
    return t`Who receives it`;
  },
  get recipientsLede() {
    return t`Each one gets only what its job needs. The model hosts are asked to keep none of it.`;
  },
  get ownKey() {
    return t`If you add your own model key in Settings → Model, what you send goes to that provider instead, under its terms.`;
  },
  get policy() {
    return t`Privacy Policy`;
  },
  get allow() {
    return t`Allow and continue`;
  },
  get allowHint() {
    return t`Lets your Sylo send this data to the services listed, then goes on`;
  },
  get deny() {
    return t`Don’t allow and sign out`;
  },
  get denyHint() {
    return t`Signs you out. Nothing is sent.`;
  },
  get failed() {
    return t`Your answer didn’t reach Sylo, so nothing has been sent. Check your connection and try again.`;
  },
  get deleteLine() {
    if (isPinned()) {
      return t`The account made when you signed in is on your server, and can be deleted in Settings → Data controls.`;
    }
    return t`The account made when you signed in can be deleted in Settings → Data controls, or by writing to hello@sylo.im.`;
  },
  get fine() {
    return t`By allowing, you let your Sylo send this data to the services above. You can read the Privacy Policy, see this list again or withdraw any time in Settings → Legal info.`;
  },
};

// The words of the iPhone consent screen itself: two calm sentences and the two answers, on one screen with no scrolling. It names the main AI
// service and says what goes to it; who receives what, in full, is in the Privacy Policy and Settings › Legal info (the words above).
export const CONSENT_SHORT = {
  get title() {
    return t`How your Sylo answers you`;
  },
  get lede() {
    if (isPinned()) {
      return t`Your Sylo lives on your server and uses the AI service it is set up with to answer you. It sends only what each reply needs, like your messages or photos.`;
    }
    return t`Your Sylo uses AI services like OpenRouter to answer you. It sends only what each reply needs, like your messages or photos, and OpenRouter’s models keep none of it.`;
  },
  get later() {
    return t`You can change this in Settings at any time.`;
  },
};
