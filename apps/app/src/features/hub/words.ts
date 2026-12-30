import { plural, t } from "@lingui/core/macro";
import { appWords } from "@sylo/protocol/client/work-source";

/** What the Hub's screens say, in one place (the copy lint reads it like any other file). */
export const HUB_LINES = {
  get title() {
    return t`Hub`;
  },
  get lede() {
    return t`Ways to make your Sylo yours.`;
  },
  get back() {
    return t`Back`;
  },
  get chats() {
    return t`Chats`;
  },
  get searchLabel() {
    return t`Search the Hub`;
  },
  // a button's verb over the item it acts on, for a screen reader ("Open Weather"): one message so a language can put the item first
  verbTitle: (verb: string, title: string) => t`${verb} ${title}`,
  verbColonTitle: (verb: string, title: string) => t`${verb}: ${title}`,
  storyOf: (at: number, count: number) => t`Story ${at} of ${count}`,
  storyLabel: (story: string, title: string, kind: string) => t`${story}. ${title}. ${kind}`,
  seeAllLabel: (title: string, seeAll: string) => t`${title}, ${seeAll}`,
  sourceOf: (title: string) => t`${title}: Full source`,
  linesOf: (n: number) => plural(n, { one: "# line", other: "# lines" }),
  get searchHint() {
    return t`Search apps, skills and souls.`;
  },
  get searchNone() {
    return t`Nothing here matches that.`;
  },
  get cancel() {
    return t`Cancel`;
  },
  get apps() {
    return t`Apps`;
  },
  get seeAll() {
    return t`See all`;
  },
  get yourSkills() {
    return t`Your skills`;
  },
  get yourSkillsNone() {
    return t`Nothing installed yet`;
  },
  yourSkillsCount: (saved: number, routines = 0) =>
    [saved > 0 ? t`${saved} installed` : undefined, routines > 0 ? t`${routines} used by routines` : undefined].filter(Boolean).join(t`, `),
  get yourSkillsSaved() {
    return t`Installed`;
  },
  yourSkillsUsedBy: (names: readonly string[]) => {
    const [first = "", second = ""] = names;
    if (names.length <= 1) return t`Used by ${first}`;
    if (names.length === 2) return t`Used by ${first} and ${second}`;
    const more = names.length - 1;
    return t`Used by ${first} and ${more} more`;
  },
  get yourSkillsUnnamed() {
    return t`a routine`;
  },
  get yourSkillsNote() {
    return t`Skills you installed, and the ones your routines use. Your Sylo reaches for installed skills first.`;
  },
  get loading() {
    return t`Opening the Hub…`;
  },
  get unavailable() {
    return t`The Hub can't be shown right now. Try again in a moment.`;
  },
  get stale() {
    return t`This list may be out of date.`;
  },
  get skills() {
    return t`Skills`;
  },
  get try() {
    return t`Try`;
  },
  get save() {
    return t`Install`;
  },
  get saved() {
    return t`Installed`;
  },
  get savedFull() {
    return t`You have installed as many skills as fit. Uninstall one to install another.`;
  },
  get asksTitle() {
    return t`Try asking`;
  },
  get souls() {
    return t`Souls`;
  },
  get use() {
    return t`Use`;
  },
  get inUse() {
    return t`In use`;
  },
  get goBack() {
    return t`Go back to how it was`;
  },
  get tone() {
    return t`Tone`;
  },
  get sample() {
    return t`How it sounds`;
  },
  get reads() {
    return t`What it tells your Sylo`;
  },
  by: (by: string) => t`Made by ${by}`,
  get notHere() {
    return t`That page isn't in the Hub.`;
  },
  get phoneOnly() {
    return t`Use a soul from your phone or computer app.`;
  },
  get signedOut() {
    return t`Sign in to use a soul.`;
  },
  get signedOutApp() {
    return t`Sign in to add apps.`;
  },
  get waiting() {
    return t`Not available right now. Check your connection and try again.`;
  },
  get older() {
    return t`A newer version of this soul is out. Using it replaces the one you have.`;
  },
  get gone() {
    return t`The soul you're using is no longer in the Hub.`;
  },
  get wentBack() {
    return t`Back to how it was`;
  },
  inUseNow: (title: string) => t`${title} is in use`,
  get failed() {
    return t`That didn't go through. Try again.`;
  },
  get you() {
    return t`You`;
  },
  get add() {
    return t`Add`;
  },
  get added() {
    return t`Added`;
  },
  get update() {
    return t`Update`;
  },
  get paused() {
    return t`Paused`;
  },
  updatedNow: (title: string) => t`${title} updated`,
  standing: {
    get running() {
      return t`Running`;
    },
    get held() {
      return t`Paused`;
    },
    get failing() {
      return t`Having trouble`;
    },
    get off() {
      return t`Not running here`;
    },
    get paused() {
      return t`Paused until tomorrow: it made more AI calls today than an app should.`;
    },
  },
  // What an app says of itself under how it stands: its own words, so they are always marked as its.
  says: (title: string, text: string) => t`${title} says: ${text}`,
  // the frame of that line on its own; the page draws it with the app's words through `saysText`
  saysLabel: (title: string) => t`${title} says:`,
  standingNote: {
    get held() {
      return t`A newer version asks for more than you added it with. It does nothing until you update it.`;
    },
    get behind() {
      return t`A newer version is waiting on your Sylo. Update Sylo on this device to see what it asks for.`;
    },
    get failing() {
      return t`Its last few runs did not work. It tries again when your Sylo uses it.`;
    },
    get off() {
      return t`Your Sylo cannot run apps from the Hub here yet.`;
    },
  },
  get open() {
    return t`Open`;
  },
  get phoneOnlyApp() {
    return t`Add apps from your phone or computer app.`;
  },
  addedNow: (title: string) => t`${title} added. Your Sylo can use it now.`,
  removedNow: (title: string) => t`${title} removed. Your Sylo won't use it any more.`,
  get yourSylo() {
    return t`Your Sylo`;
  },
  // the card that closes a page: the same on every item, so it stands apart from Safety (no person is said to have read anything: Sylo's audit did)
  get auditedTitle() {
    return t`Audited by Sylo`;
  },
  get auditedHome() {
    return t`Sylo audits every item before it is in the Hub. The source is public, so anyone can audit it too.`;
  },
  auditedOn: (date: string) => t`Audited by Sylo on ${date}`,
  // an entry from the community (hub spec, rule 10): who made it, and how it was reviewed, told as it was
  byAuthor: (login: string) => t`By ${login}`,
  get reviewRow() {
    return t`Review`;
  },
  get reviewedBySylo() {
    return t`Reviewed by Sylo`;
  },
  get reviewedByMaintainer() {
    return t`Reviewed by a maintainer`;
  },
  get checkedAutomatically() {
    return t`Checked automatically`;
  },
  get checkedRow() {
    return t`Checked`;
  },
  checkedOn: (date: string) => t`Checked automatically on ${date}`,
  maintainerOn: (date: string) => t`Reviewed by a maintainer on ${date}`,
  get checkedFound() {
    return t`The automatic checks found nothing to stop it. Nobody at Sylo has read every line: the report says what was checked, and the source is public.`;
  },
  get maintainerFound() {
    return t`A maintainer merged it after the automatic checks. The report says what was checked, and the source is public.`;
  },
  get reportRow() {
    return t({ message: "Report", context: "a written report" });
  },
  get seeReport() {
    return t`See the report`;
  },
  get withdrawnPage() {
    return t`This was withdrawn from the Hub and can't be added now.`;
  },
  get withdrawnTitle() {
    return t`Withdrawn from the Hub`;
  },
  get withdrawnKind() {
    return t`Withdrawn`;
  },
  insideCommunity: (login: string, how: "sylo" | "maintainer" | "checked") =>
    how === "sylo"
      ? t`Made by ${login} and reviewed by Sylo. What it can reach, and what it never does, are in Safety.`
      : how === "maintainer"
        ? t`Made by ${login} and reviewed by a maintainer. What it can reach, and what it never does, are in Safety.`
        : t`Made by ${login} and checked automatically. What it can reach, and what it never does, are in Safety.`,
  get withdrawnApp() {
    return t`An app of it that you added has stopped and was removed from your Sylo.`;
  },
  get auditedFound() {
    return t`No security problems found. The source is public, so anyone can audit it.`;
  },
  // What a tap on Audit or Edit puts in the composer, and so in the person's own sent message, is these plain words and nothing else. How an audit is done and
  // how a copy is made is the loop's to say (packages/loop/src/hub-item.ts): it reads the item the message is about and writes its own instructions, so no
  // wording of the app's is ever in the message, and a Hub item with no skill of its own is audited all the same.
  auditAsk: (title: string) => t`Audit ${title} for me`,
  editAsk: (title: string) => t`Make my own copy of ${title}`,
  // reading an item
  // a page
  get whatItDoes() {
    return t`What it does`;
  },
  get knowsTitle() {
    return t`What it knows about you`;
  },
  get knowsNote() {
    return t`It reads your notes first, so it doesn't ask you what it already knows.`;
  },
  get sitesFallback() {
    return t`Sites it looks at`;
  },
  get browserFallback() {
    return t`It opens pages for you.`;
  },
  get needBrowser() {
    return t`A browser`;
  },
  get never() {
    return t`It never`;
  },
  get changesLine() {
    return t`How your Sylo talks and what it cares about`;
  },
  // what holds for every skill: it only supplies steps, so sign-in details stay on your device, a payment needs your approval of the shop and the amount, and only your device approves
  get skillNever() {
    return [
      t`Reads your sign-in details`,
      t`Pays without your approval of the shop and the amount`,
      t`Approves anything for you`,
      t`Changes without Sylo reviewing it`,
    ];
  },
  get stays() {
    return [t`Its name and look`, t`Everything it knows about you`, t`Your approvals`];
  },
  get fewerLines() {
    return t`Show less`;
  },
  get showAll() {
    return t`Show all`;
  },
  get remove() {
    return t`Remove`;
  },
  get uninstall() {
    return t`Uninstall`;
  },
  get stopUsing() {
    return t`Stop using`;
  },
  removedSkill: (title: string) => t`${title} uninstalled.`,
  get viewUsage() {
    return t`View usage`;
  },
  get manage() {
    return t`Manage`;
  },
  // how an item the person has stands, under its buttons ("Added · Running")
  addedLine: (stands: string) => t`Added · ${stands}`,
  get standsSaved() {
    return t`Installed`;
  },
  get standsInUse() {
    return t`In use`;
  },
  get standsAdded() {
    return t`Added`;
  },
  // what an item's page says is inside it, in a sentence or two and never its code
  insideSandbox: (size: string) => t`It runs in a sandbox with no network. Its code is ${size}.`,
  get insideSkill() {
    return t`Written instructions your Sylo follows when it uses this skill.`;
  },
  insideSkillFiles: (n: number) =>
    plural(n, { one: "It comes with # reference file it can open for more detail.", other: "It comes with # reference files it can open for more detail." }),
  get insideSoul() {
    return t`Plain words that describe how your Sylo talks and what it cares about.`;
  },
  // the page of one app's usage
  get usageSparks() {
    return t`Sparks`;
  },
  get usageToday() {
    return t`Used today`;
  },
  get usageWeek() {
    return t`This week`;
  },
  get usageNote() {
    return t`This shows the Sparks its work used, and nothing of what it was about.`;
  },
  get usageNone() {
    return t`Nothing used yet`;
  },
  get usageNoneNote() {
    return t`Its Sparks show here once your Sylo has used it.`;
  },
  get usageNotAdded() {
    return t`Add it to see its usage here.`;
  },
  get stripApp() {
    return t`App`;
  },
  get stripSoul() {
    return t`Soul`;
  },
  get stripSkill() {
    return t`Skill`;
  },
  get bySylo() {
    return t`Created by Sylo`;
  },
  get category() {
    return t`Category`;
  },
  get size() {
    return t`Size`;
  },
  get version() {
    return t`Version`;
  },
  get length() {
    return t`Length`;
  },
  get works() {
    return t`Works`;
  },
  get builtIn() {
    return t`Built in`;
  },
  get wordsOnly() {
    return t`Words only`;
  },
  get everywhere() {
    return t`Everywhere`;
  },
  get share() {
    return t`Share`;
  },
  get linkCopied() {
    return t`Link copied`;
  },
  get yourSkillsTitle() {
    return t`Your skills`;
  },
  get skillsEmpty() {
    return t`Install a skill and it is here, ready for your Sylo to reach for. So is any skill a routine uses.`;
  },
  // an item's page: the sections, the Safety card, what's inside and the facts at the foot
  get insideTitle() {
    return t`What's inside`;
  },
  // what changed since an earlier version of a tool app
  changesTitle: (version: number) => t`What changed since version ${version}`,
  get changesNote() {
    return t`Worked out on your device from the Hub's own files for each version, so nothing here is taken on trust.`;
  },
  get changesCodeSame() {
    return t`The code is the same.`;
  },
  linesChanged: (added: number, removed: number) => plural(added, { one: `# line added, ${removed} removed`, other: `# lines added, ${removed} removed` }),
  get changesAskTitle() {
    return t`In its tools and what it asks for`;
  },
  get changesAskSame() {
    return t`Its tools and what it asks for are the same.`;
  },
  kilobytes: (bytes: number) => {
    const kb = Math.max(1, Math.round(bytes / 1024));
    return t`${kb} KB`;
  },
  get sandboxed() {
    return t`In a sandbox`;
  },
  get insideApp() {
    return t`This app is part of Sylo itself. What it can reach, and what it never does, are in Safety.`;
  },
  get viewFullSource() {
    return t`See full source`;
  },
  get viewFullSourceHint() {
    return t`Opens every line it is made of`;
  },
  get safetyTitle() {
    return t`Safety`;
  },
  get canUse() {
    return t`It can use`;
  },
  get worksWith() {
    return t`Works with`;
  },
  get youNeed() {
    return t`You'll need`;
  },
  get canReach() {
    return t`It can reach`;
  },
  get reachNone() {
    return t`Nothing. It works only on what you give it.`;
  },
  get changes() {
    return t`It changes`;
  },
  get staysYours() {
    return t`Stays yours`;
  },
  get verifiedTitle() {
    return t`Verified copy`;
  },
  get verifiedNote() {
    return t`Your Sylo checks each file's fingerprint, so the copy you add is exactly the one that was audited.`;
  },
  get showHashes() {
    return t`Show fingerprints`;
  },
  get hideHashes() {
    return t`Hide fingerprints`;
  },
  get hashInstructions() {
    return t`Instructions`;
  },
  get hashPicture() {
    return t`Picture`;
  },
  get hashCode() {
    return t`Code`;
  },
  get hashTools() {
    return t`Tools`;
  },
  hashCodeOf: (version: number) => t`Code, version ${version}`,
  hashToolsOf: (version: number) => t`Tools, version ${version}`,
  get hashCopied() {
    return t`Copied`;
  },
  copyHash: (label: string) => t`Copy the ${label} hash`,
  get auditThis() {
    return t`Audit it yourself`;
  },
  get editCopy() {
    return t`Edit a copy`;
  },
  get askThis() {
    return t`Ask this`;
  },
  get asksNote() {
    return t`Tap one to try it.`;
  },
  get infoTitle() {
    return t`Information`;
  },
  get madeBy() {
    return t`Created by`;
  },
  get reviewedOn() {
    return t`Audited`;
  },
  get worksOn() {
    return t`Works on`;
  },
  get runs() {
    return t`Runs`;
  },
  get sourceRow() {
    return t`Source`;
  },
  get sourceHub() {
    return t`In the Hub`;
  },
  get sourceTitle() {
    return t`Full source`;
  },
  get sourceLede() {
    return t`Every line it is made of, exactly as it is signed into the Hub. Nothing is left out.`;
  },
  get sourceMain() {
    return t`Main text`;
  },
  get sourceListing() {
    return t`Its listing`;
  },
  screenOf: (title: string, at: number, of: number) => t`${title}, screen ${at} of ${of}`,
  openScreen: (name: string) => t`Open ${name}`,
  get previous() {
    return t`Previous`;
  },
  get next() {
    return t`Next`;
  },
  get more() {
    return t`more`;
  },
  get less() {
    return t`less`;
  },

  get sourceFallback() {
    return t`Source`;
  },
  get nameSylo() {
    return t`Sylo`;
  },
  get previewTitle() {
    return t`Preview`;
  },
  showAllN: (n: number) => t`Show all ${n}`,
} as const;

/** The line that says why Use and Go back are off here, if they are. */
export function whyNotLine(why: "signed_out" | "browser" | "waiting" | undefined): string | undefined {
  return why === "browser" ? HUB_LINES.phoneOnly : why === "signed_out" ? HUB_LINES.signedOut : why === "waiting" ? HUB_LINES.waiting : undefined;
}

/** First-strong isolate and its end: the app's words take their own direction from their first strong character and cannot reorder what is around them. */
const FSI = "\u2068";
const PDI = "\u2069";

/**
 * The one string the Hub draws for what an app said of itself: "<Title> says:", then the app's words, whole, between one isolate pair. The words are cleaned first with
 * the rule every write of an app's words meets (no bidi control, zero-width or other invisible character), so nothing in them can close the isolate early or reorder
 * the label; the only controls in the result are ours. The label is first in the string, so it is first on screen in any mix of directions.
 */
export function saysText(title: string, words: string): string {
  return `${HUB_LINES.saysLabel(title)} ${FSI}${appWords(words)}${PDI}`;
}
