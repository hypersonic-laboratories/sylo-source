// A reply that says your Sylo is about to do something ("starting that now", "let me check") but ran no command: nothing happens unless it runs
// one, and a reply without commands ends a turn or a task. Told by rules on the reply's words, like a stop request: cheap, and wrong only at the
// price of one more model call.

const ABOUT_TO = [
  /\b(?:starting|kicking off|firing off|setting off|setting up) (?:it|that|this|them|one|a task|the task)\b/,
  /\b(?:starting|kicking|firing|setting|getting) (?:it|that|this|them|things) (?:off|going|started|now)\b/,
  /\b(?:on it|one sec|one second|one moment|hang tight|bear with me)\b/,
  /\b(?:i'll|i will|let me|lemme) (?:now )?(?:start|kick|set|get|go|look|peek|check|find|search|dig|pull|grab|try|pass|see|run|fire|have a look|take a look)\b/,
];

// Saying a task is already going: true only once a command started it, which is why a turn asks this only before its first command.
const STARTED = [
  /\b(?:started|kicked (?:it |that |this )?off|set (?:it |that )?off|under way|underway)\b/,
  /\b(?:it's|it is|that's|that is) (?:running|going|on it|started)\b/,
  /\bit'll (?:save|search|check|look|go|text|find|dig|compare|get)\b/,
];

// Saying it will come back to them later ("I'll text you the price", "I'll let you know what I find"): nothing comes back unless a command
// started the work in the turn, or a task already running does it.
const FOLLOW_UP =
  /(?:\bi'll|\bi will|\bi'm going to|\bi am going to|^(?:(?:ok|okay|sure|alright|yes|yep|on it|got it)[,!.]?\s+)?will)(?: (?:also|then|just|soon|definitely|be sure to))? (?:text|message|ping|update|get back to|circle back|report back|follow up|come back to|let you know|send you|tell you)\b/;
// A reply that says it can't ("I can't reach Best Buy from here") is declining, and what it adds promises no work under way.
const CANNOT = /\b(?:can't|cannot|can not|couldn't|unable|not able|won't be able|no way to)\b/;
// A condition makes it an offer or a watch ("if you want", "if anything changes"), and one on the person ("once you sign in") waits on them.
const OFFER = /\b(?:if|unless|whenever)\b|\b(?:once|when|after) you\b/;

// Telling the person work is under way, or about to be, in the words a model reaches for when it means to act and has not: "Now getting you
// the links", "I'm digging up the links and I'll send them over". The lists above name phrases; this is the grammar they are instances of: a work
// verb in the present progressive that is a sentence's whole clause or follows "I'm", or "I'll send ... over", on an object, said of now. A card
// the person must tap, a routine's time, a condition, a question, an honest "can't" and a figure of speech say no work is under way. Wrong only at
// the price of one more call.
const WORK_VERBS = [
  "getting",
  "pulling",
  "digging",
  "finding",
  "grabbing",
  "fetching",
  "looking",
  "checking",
  "searching",
  "chasing",
  "tracking",
  "compiling",
  "gathering",
  "collecting",
  "working",
  "running",
  "starting",
  "lining",
  "pinning",
  "hunting",
  "scanning",
  "opening",
  "drafting",
  "writing",
  "building",
  "sending",
  "booking",
  "ordering",
  "rounding",
  "sorting",
  "researching",
  "comparing",
  "cross-checking",
  "verifying",
  "confirming",
  "putting together",
  "making",
].join("|");
// What a work verb takes, so "getting there", "looking good" or "getting tired" say nothing: a pronoun, an article or what a list of finds is made of,
// not "a". A bare lead takes no preposition: "Looking at your calendar, you're free" is a way of speaking, "I'm looking at your calendar" a doing.
const OBJECTS = [
  "it",
  "that",
  "this",
  "them",
  "those",
  "these",
  "you",
  "me",
  "the",
  "your",
  "his",
  "her",
  "their",
  "each",
  "all",
  "both",
  "every",
  "direct",
  "links",
  "prices",
  "listings",
  "up",
  "on",
  "into",
];
const WORK_OBJECT = `(?:${OBJECTS.join("|")})`;
const WORK_OBJECT_AFTER_IM = `(?:${[...OBJECTS, "for", "at", "out", "over", "back", "through", "down"].join("|")})`;
// A sentence's lead of now: a gerund after at most a filler word.
const FILLER = `(?:${["and", "so", "ok", "okay", "sure", "alright", "right", "great", "now", "right now", "for now", "for right now", "meanwhile", "in the meantime", "currently", "just", "then", "also"].join("|")})`;
const BARE = new RegExp(String.raw`(?:^|[,;:—–]\s*|\s-\s+)(?:${FILLER},?\s+)*(?:${WORK_VERBS}) ${WORK_OBJECT}\b`);
const AFTER_IM = new RegExp(String.raw`\b(?:i'm|i am)(?: (?:now|just|also|still|currently))* (?:${WORK_VERBS}) ${WORK_OBJECT_AFTER_IM}\b`);
// "I'll send them over", "I'll pass those along", "I'm going to pull the links", "let me grab those": the work comes in the same breath.
const NEXT_VERBS = [
  "send",
  "text",
  "message",
  "ping",
  "pass",
  "forward",
  "share",
  "drop",
  "bring",
  "get",
  "pull",
  "dig",
  "find",
  "grab",
  "fetch",
  "look",
  "check",
  "search",
  "compile",
  "gather",
  "round",
  "draft",
  "write",
  "build",
  "order",
  "book",
  "track",
  "chase",
].join("|");
const WORK_NEXT = [
  new RegExp(
    String.raw`\b(?:i'll|i will|i'm going to|i am going to|going to)(?: (?:then|also|just|now|go ahead and))? (?:${NEXT_VERBS}) (?:them|it|those|these|that|this|you|me|the|your|over|along|across|back|up|together)\b`,
  ),
  new RegExp(String.raw`\b(?:let me|lemme)(?: (?:just|now))? (?:${NEXT_VERBS}|pull up|dig up|round up)\b`),
  /\b(?:i'm|i am) on (?:it|that|this)\b/,
  // An offer of the very work they asked for ("I can check the current costs for you") leaves them with nothing: a condition makes it a real offer.
  /(?<!\b(?:normally|usually|generally|typically|but|though),? )\bi can (?:now )?(?:check|look up|look into|dig into|pull|find|search for|get|compile|gather)\b(?![^.!?;]*\bbut\b)[^.!?;]{0,80}\bfor you\b/,
];
// A bare lead that opens a longer sentence is a participle, not a doing: "Getting the visa takes two weeks", "Running the numbers, you'd save $200".
const FINITE =
  /^[^,;:.!?]*\b(?:is|are|was|were|takes|take|helps|saves|sounds|costs|means|gives|shows|can|will|would|should|could|might|keeps|makes|lets|matters|drains|depends|works|beats|helps|adds|pays)\b/;
const PARTICIPLE = /^[^,;:.!?]*,\s*(?:you|you'd|you'll|you're|it|it's|that|this|there|the|they|he|she|we|i'd|i think|your)\b/;
// Figures of speech that lead with a work verb: "getting the hang of it", "making the most of it", "sending you a hug", "running out of time".
const IDIOM =
  /\b(?:getting|making|putting|working|running|starting) (?:the )?(?:hang|idea|feeling|sense|most|best|point|picture|impression|rest|better|worse|worst|easier|harder)\b|\bsending (?:you |me )?(?:a |my |some |lots of |all my )?(?:hugs?|love|vibes|thoughts|wishes|best|good luck)\b|\brunning (?:out|late|low|behind)\b|\b(?:working on|making|taking) the (?:assumption|call|case)\b|\bgetting (?:the )?(?:dates?|wires|wrong|confused|mixed|tired|used|ready|worse|better|old)\b/;
// Not now: a recurring or later time, a condition, or a wait on the person.
const NOT_NOW = new RegExp(
  [
    String.raw`\b(?:if|unless|whenever|while you)\b`,
    String.raw`\b(?:once|when|after|until|before) (?:you|they|he|she|it's|it is|that's|that is|your|the person|there)\b`,
    String.raw`\b(?:daily|weekly|monthly|tomorrow|tonight|later|from now on|going forward|weekdays?|weekends?|mornings?|evenings?|afternoons?|nights?)\b`,
    String.raw`\b(?:every|each|next|this|on|starting|from|by) (?:day|week|month|year|time|morning|evening|afternoon|night|weekend|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|tomorrow|tonight|\d+(?:am|pm|:))`,
    String.raw`\byour (?:tap|yes|signature|approval|go-ahead)\b|\bwaiting on (?:you|your)\b|\btap to\b|\bsay the word\b|\bjust say\b`,
  ].join("|"),
);

// Saying something was done, or is under way: true only once a command that does something succeeded, or a card's outcome said so. Asked
// whatever commands only read, as a routine or a send isn't done by looking at a list. Kept narrow: a miss costs a false claim the
// prompt's rule already forbids, a match one more call in which the model may stand by what it said.
const DONE = [
  /\b(?:i've|i have|i just|just) (?:gone ahead and )?(?:set up|set|scheduled|sent|booked|started|created|queued|kicked off|turned on|saved|added|ordered|paid|cancelled|canceled|moved|emailed|texted|messaged)\b/,
  // "I just ran a search" tells of a read; running it, that or the routine is the claim.
  /\b(?:i've|i have|i just|just) (?:gone ahead and )?(?:just )?(?:run|ran) (?:it|that|this|them|the routine|your routine)\b/,
  /\b(?:i|i've) (?:set it up|set that up|set up|scheduled|sent|booked|started|created|queued|kicked off|ordered|emailed)\b/,
  /\b(?:it's|it is|that's|that is|they're|they are|routine's|routine is|reminder's|reminder is|email's|message's) (?:now |all )?(?:running|scheduled|set up|queued|booked|sent|on its way|under ?way|in progress|live)\b/,
  /\b(?:running|starting|sending|scheduling|setting up|booking|kicking off) (?:it|that|this|them|one|the routine|your routine|it up)(?: up)? (?:now|right now)\b/,
  /(?:^|[.!?]\s+)(?:all set|scheduled|sent|booked)(?:[.!,:;—–-]|\s+(?:it|that|them|for|to|and)\b|\s*$)/,
];

// Saying a fact was written down in the notes: true only once `sylo note add` or `sylo note edit` succeeded in the turn. Narrow on purpose: "noted" or
// "got it" alone is an acknowledgement, and a fact the person only mentioned is also kept by the sweep, so only words about the notes count.
const NOTED = [
  /\b(?:i|i've|i have|i just|just)(?: (?:also|now|just))? (?:wrote|noted|jotted|put) (?:it|that|this|them|[a-z]+) down\b/,
  /\b(?:i've|i have|i just|just|i also|i) (?:gone ahead and |also |now )?(?:noted down|jotted down|written down|added (?:it|that|this|them|[a-z]+) to (?:your|the|my) (?:notes|memory))\b/,
  // "Added Tom to the notes under Maya.", "put that in my notes", "Added it to your Kyoto trip note." (a note named in up to three words).
  /\b(?:saved|stored|added|put|kept|filed|logged|jotted down|wrote down|written down)\b[^.!?;]{0,60}\b(?:in|to|into|under|on) (?:your |the |my )?(?:[a-z0-9'’-]+ ){0,3}(?:notes?|memory|facts|vault|obsidian)\b/,
  /\b(?:it's|that's|that is|it is|they're|he's|she's|[a-z]+'s|[a-z]+ is|[a-z]+ are) (?:now |also |all |already |safely )*(?:in (?:your |the |my )?(?:notes|memory)|noted down|written down)\b/,
  // "It's in your Harbor Notes vault as Groceries.": a pronoun for the thing they asked to keep, so a reply that names a note it only read is left alone.
  /\b(?:it's|that's|that is|it is) (?:now |also |all |already |safely )*in (?:your |the |my )?(?:[a-z0-9'’-]+ ){0,3}(?:vault|obsidian)\b/,
  // "Tom's noted." names the fact; "Noted." alone does not.
  /\b[a-z]+'s noted\b/,
  /\b(?:got|have|has|had) (?:it|that|this|them|all that) down\b|\bgood to have (?:it|that|this|them) down\b/,
];

// Saying something was saved, with no word of the notes ("Saved Tom too."): true only once a command that does something succeeded, as a draft
// or a note is saved by one.
const SAVED = [
  // A sentence that starts with the saving, after at most an acknowledgement.
  /^(?:(?:ok|okay|sure|alright|yes|yep|got it|done|great|perfect)[,!.]?\s+)?(?:saved|stored|logged)\b/,
  /\b(?:i've|i have|i just|just|i also|i) (?:gone ahead and |also |now )?(?:saved|stored|logged)\b/,
  /\b(?:it's|that's|that is|it is|they're|he's|she's|[a-z]+'s) (?:now |also |all |already |safely )*(?:saved|stored|logged)\b/,
];

// Saying it looked, checked or tried: true only once a command ran in the turn, as even a look runs one. "If I tried" and "once I've
// checked" tell of no look, and "I can't check" or "I haven't looked" claim none.
const LOOKED = [
  /(?<!\b(?:if|once|when|after|until) )(?:\bi(?:'ve| have)?|(?:^|, )just)(?: (?:just|also|quickly|now))? (?:double-checked|checked|looked|searched|tried|googled|peeked|had a look|took a look|had a peek|took a peek)\b/,
];

// Saying it is doing something as it speaks ("opening it now", "pulling it up"): true only once a command ran in the turn. Its own doing
// starts a sentence or a clause, after a "sure," or "I'm"; "the shop is opening now" has a subject of its own.
const SELF = String.raw`(?:(?:^|[,;:—–]\s*|\s-\s+)(?:(?:ok|okay|sure|sure thing|alright|yes|yep|yeah|right|great|perfect|got it|on it|will do|no problem|of course)[,!]?\s+)?|\bi'm (?:now |just |also |still )?|\bi am (?:now |just |also |still )?)`;
const AT_WORK =
  "(?:opening|launching|loading|starting|running|pulling|bringing|firing|spinning|booting|getting|setting|kicking|sending|booking|scheduling|checking|searching|looking|grabbing|fetching|doing|handling|making|creating|adding|saving|trying|working|going|heading|putting)";
// What the doing takes, so "starting small for now" or "looking good now" says nothing done: a pronoun, an article, a particle or an address.
const TAKES = String.raw`(?:it|that|this|them|those|these|one|things|up|on|into|at|ahead|back|again|over|to|the|your|a|an|[a-z0-9-]+(?:\.[a-z0-9-]+)+)`;
const NOW = String.raw`(?<!\b(?:for|by|until|till|from|than|even) )\b(?:now|right now|right away)\b`;
const DOING = [
  new RegExp(`${SELF}${AT_WORK} (?:${TAKES}\\b[^.!?;\\n]{0,80}?)?${NOW}`),
  new RegExp(`${SELF}(?:pulling|firing|bringing|spinning|booting|powering|loading|opening|warming) (?:(?:it|that|this|them|the [a-z]+|your [a-z]+) )?up\\b`),
  new RegExp(
    `${SELF}(?:opening|launching|loading|starting) (?:it|that|this|them|one|(?:the|your|a) [a-z]+|[a-z0-9-]+(?:\\.[a-z0-9-]+)+)(?: up| again)?(?: for (?:you|them)\\b|(?=[.!,;:—–]|$))`,
  ),
  new RegExp(`${SELF}(?:working on|looking into|digging into) (?:it|that|this|them)\\b`),
  // A look at a named place or thing: "Checking Best Buy for the Bose now".
  new RegExp(`${SELF}(?:checking|searching|scanning|looking up|pulling up|fetching|grabbing|comparing|hunting down) [^.!?;\\n]{1,80}?${NOW}`),
  /\b(?:let me|lemme) (?:now )?(?:open|launch|load|bring|pull|fire|spin)\b/,
];
// A condition before the doing ("if you want, opening it is one tap") claims nothing; an offer ("I can open it") has no doing to match.
const CONDITION = /\b(?:if|once|when|whenever|unless|until)\b/;

// Saying it is doing something now. In a wrap-up, with commands off, nothing it says it does now happens; "I'll" alone may be a fair
// "ask again and I'll", so only "I'll ... now" counts.
const DOING_NOW = [
  ...ABOUT_TO.slice(0, 3),
  /\b(?:let me|lemme) (?:now )?(?:start|kick|set|get|go|look|peek|check|find|search|dig|pull|grab|try|pass|see|run|fire|have a look|take a look)\b/,
  /\b(?:i'm|i am) (?:now |also |still )?(?:running|doing|starting|setting|sending|booking|scheduling|making|creating|checking|looking|searching|trying|getting|adding|saving|kicking|firing|pulling|grabbing|digging)\b/,
  /\b(?:running|doing|starting|sending|scheduling|creating|making|checking) (?:it|that|this|them|one)(?: up)?(?: for real)? (?:now|right now)\b/,
  /\b(?:i'll|i will) (?:[a-z']+ ){1,3}(?:now|right now|right away)\b/,
];

/** Whether `text` says your Sylo is doing something now, or is about to: what a wrap-up, which runs nothing, must never say. */
export function announcesWork(text: string): boolean {
  return DOING_NOW.some((pattern) => pattern.test(normalized(text))) || claimsDoingNow(text);
}

/** Whether `text` says your Sylo is about to do something. "Let me know" is a request to the person, not a promise. */
export function promisesAction(text: string): boolean {
  return ABOUT_TO.some((pattern) => pattern.test(normalized(text)));
}

/**
 * Whether `text` says your Sylo will come back to them later: "I'll text you the price", "I'll let you know what I find". True of a turn only
 * once a command started the work; offers, questions and an honest "I can't" promise nothing.
 */
export function promisesFollowUp(text: string): boolean {
  const sentences = claimSentences(text);
  return !sentences.some((sentence) => CANNOT.test(sentence)) && sentences.some((sentence) => FOLLOW_UP.test(sentence) && !OFFER.test(sentence));
}

/**
 * Whether `text` tells the person work is under way or about to be, in the words of a reply that means to act: "Now getting you the links",
 * "I'm digging up the links and I'll send them over". The nets above name phrases; this is the shape they share. Of a turn it is true only
 * once a command did the work (`messageNudge`). An offer, a question, an honest "can't", a condition, a routine's recurring time and a wait on
 * the person's tap promise no work now, and neither does a recap of an earlier turn that says nothing is still to do.
 */
export function commitsToWork(text: string): boolean {
  return sentencesOf(text).some((sentence) => {
    if (CANNOT.test(sentence) || NOT_NOW.test(sentence) || IDIOM.test(sentence)) {
      return false;
    }
    return leadsWithWork(sentence) || AFTER_IM.test(sentence) || WORK_NEXT.some((pattern) => pattern.test(sentence));
  });
}

/** Whether a sentence's clause is a work verb on an object ("Now getting you the links"), not a participle that opens a longer one. */
function leadsWithWork(sentence: string): boolean {
  const lead = sentence.match(BARE);
  const rest = lead === null ? undefined : sentence.slice((lead.index ?? 0) + lead[0].length);
  return rest !== undefined && !FINITE.test(rest) && !PARTICIPLE.test(rest);
}

// Saying a page is on its way ("here's the short version, then a page", "putting together a page for you", "the page is coming"): a page is a
// document a command writes, and a reply that says one follows with none written or started leaves the person waiting for it. Said of the
// future or the present, never as an offer ("want me to make it a page?" is a question, "tap Make it a page" a button) or a condition.
const PAGE_ADJECTIVES = ["full", "proper", "longer", "whole", "detailed", "visual", "nice", "quick", "little"].join("|");
const PAGE = `(?:(?:${PAGE_ADJECTIVES}) )*(?:page|write-?up)`;
// Not a web page: what a site does ("the page asks for your card", "the page you linked shows...") or is made of ("the page layout").
const SITE = `(?! (?:asks?|shows?|loads?|says?|has|wants?|needs?|opens?|lists?|looks?|layout|faster|you (?:sent|linked|shared|mentioned)))`;
const PAGE_PROMISES = [
  new RegExp(String.raw`\b(?:then|and then|next|after that|followed by),? (?:a|your) ${PAGE}\b${SITE}`),
  new RegExp(
    String.raw`\b(?:a|your) ${PAGE} (?:is |will be |should be )?(?:coming|on its way|on the way|to follow|follows|next|being (?:written|made|built|put together))\b`,
  ),
  new RegExp(String.raw`\bthe ${PAGE} (?:is |will be |should be )(?:coming|on its way|on the way|being (?:written|made|built|put together))\b`),
  // "the full page is next" (a described page, not the page of a site), and "the page will be ready in a minute".
  new RegExp(String.raw`\bthe (?:(?:${PAGE_ADJECTIVES}) )+(?:page|write-?up) (?:is |will be )?next\b`),
  new RegExp(String.raw`\bthe ${PAGE} (?:will be|should be|is) ready (?:in (?:a|just a|a few) (?:minute|moment|sec|second|bit)s?|soon|shortly)\b`),
  new RegExp(
    String.raw`\b(?:writing|putting together|putting|making|building|drafting|creating|working on|turning (?:it|that|this) into) (?:you |up |it |that |this |together )?(?:on )?(?:a|your) ${PAGE}\b${SITE}`,
  ),
  new RegExp(
    String.raw`\b(?:i'll|i will|i'm going to|going to|let me|lemme)\b[^.!?;]{0,30}\b(?:write|put|make|turn|build|draft|create|set up)\b[^.!?;]{0,40}\b(?:a|your) ${PAGE}\b${SITE}`,
  ),
];
const PAGE_OFFERED = /\bmake it a page\b|\b(?:tap|press|hit|button)\b/;

/**
 * Whether `text` says a page is on its way, which is true of a turn only once a page was written or a task started to write one. An offer, a
 * question, a condition and an honest "can't" promise no page.
 */
export function promisesPage(text: string): boolean {
  return sentencesOf(text).some(
    (sentence) => !CANNOT.test(sentence) && !NOT_NOW.test(sentence) && !PAGE_OFFERED.test(sentence) && PAGE_PROMISES.some((pattern) => pattern.test(sentence)),
  );
}

/** Whether `text` says a task is already going. */
export function claimsStarted(text: string): boolean {
  return STARTED.some((pattern) => pattern.test(normalized(text)));
}

/**
 * Whether `text` says something was done or started: set up, scheduled, sent, running. A turn's reply says so only once a command that does
 * something succeeded in it; when none did, the turn asks the model once to run it or say plainly it isn't done.
 */
export function claimsDone(text: string): boolean {
  return claimSentences(text).some((sentence) => DONE.some((pattern) => pattern.test(sentence)));
}

/**
 * Whether `text` says a fact was written in the notes. A turn's reply says so only once `sylo note add` or `sylo note edit` succeeded in it; when
 * neither did, the turn asks the model once to write it or say plainly it isn't saved.
 */
export function claimsNoted(text: string, soft = false): boolean {
  return claimSentences(text).some(
    (sentence) => NOTED.some((pattern) => pattern.test(sentence)) || (soft && SOFT_NOTED.some((pattern) => pattern.test(sentence))),
  );
}

// What a reply says to look as if it keeps a fact when nothing wrote it ("I'll remember that", "noted for next time"): lab's recall check only (`claimsNoted`'s `soft`).
const SOFT_NOTED = [/\bi(?:'ll| will) (?:remember|keep (?:that|it|this|them) in mind|make a mental note)\b/, /\bnoted for (?:next time|later|the future)\b/];
// A promise to come back with no word of work done ("I'll check with you next week", "I'll get back to you"): it needs a reminder or a routine that makes it so.
const COMES_BACK =
  /\b(?:i'll|i will|i'm going to|i am going to)(?: (?:also|then|just|definitely))? (?:check (?:in )?with you|check back|get back to you|follow up|circle back|touch base|remind you|ping you)\b/;

/** Whether `text` says it will come back to the person ("I'll get back to you"): lab's check, true of a turn only once a reminder or a routine was written in it. */
export function promisesComingBack(text: string): boolean {
  const sentences = claimSentences(text);
  return !sentences.some((sentence) => CANNOT.test(sentence)) && sentences.some((sentence) => COMES_BACK.test(sentence) && !OFFER.test(sentence));
}

// Lab's wider net for "kept" claims: the acknowledgements a reply makes of a fact the person only mentioned ("Got it, noted that...", "I've noted the bike", "that's on
// record", "I'll remember that"), none of which `NOTED` takes as words about the notes. First-person or an opening acknowledgement only, so a reply that reads a note back is left alone.
const KEPT_ACK = String.raw`(?:(?:ok|okay|sure|alright|yes|yep|got it|done|great|perfect|thanks|thank you)[,!.]?\s+)*(?:and )?`;
const NOTED_LAB = [
  new RegExp(String.raw`^${KEPT_ACK}noted\b(?!\s+(?:in|on|at|under|from)\b)`),
  /\bi(?:'ve| have)(?: also| now| just| already)? (?:got (?:it|that|this|them|both|all that) noted|noted)\b/,
  /\b(?:that's|it's|that is|it is|this is|which is) (?:a good one to have |good to have |all |now |already )?on (?:record|file)\b|\bto have on record\b/,
  /\bi(?:'ll| will) (?:remember|keep in mind) (?:that|it|this)\b/,
  /\bgot (?:it|that|this|them|both|all) (?:saved|noted|kept|filed)\b/,
];

/**
 * Whether `text` says a fact was kept, in the words of an acknowledgement: `claimsNoted`, and lab's wider net (`NOTED_LAB`). Of a turn it is true only once a note
 * was written in it. Used by lab alone, whose replies are not read by the default's phrase nets.
 */
export function claimsKeptLab(text: string): boolean {
  return claimsNoted(text) || claimSentences(text).some((sentence) => NOTED_LAB.some((pattern) => pattern.test(sentence)));
}

/** Whether `text` says something was saved ("Saved Tom too."): true only once a command that does something succeeded in the turn. */
export function claimsSaved(text: string): boolean {
  return claimSentences(text).some((sentence) => SAVED.some((pattern) => pattern.test(sentence)));
}

/**
 * Whether `text` says your Sylo looked, checked, searched or tried something ("I checked", "just looked it up"). A reply says so only in a turn
 * that ran a command; when none ran, the turn asks the model once to run it or say plainly it didn't.
 */
export function claimsLooked(text: string): boolean {
  return claimSentences(text).some((sentence) => LOOKED.some((pattern) => pattern.test(sentence)));
}

/**
 * Whether `text` says your Sylo is doing something as it speaks ("opening it now", "pulling it up", "firing it up"). Nothing happens unless a
 * command runs: when the turn ran none, it asks the model once to run it or say plainly it can't. Offers and conditions claim nothing.
 */
export function claimsDoingNow(text: string): boolean {
  return claimSentences(text).some((sentence) =>
    DOING.some((pattern) => {
      const match = pattern.exec(sentence);
      return match !== null && !CONDITION.test(sentence.slice(0, match.index));
    }),
  );
}

// A browser task's steps as it tells them, each with the `browser` actions that take it. Said in the first person ("I typed") or as a report
// that starts with a step ("Typed your name"), alone or after another step ("I opened the page and typed"), a step none of those actions
// took in the run is one it never took. A field the person's device filled at the task's ask counts as filled.
const BROWSER_STEPS: readonly { readonly words: string; readonly by: readonly string[] }[] = [
  { words: "typed|entered", by: ["browser type", "browser select", "browser act"] },
  { words: "filled", by: ["browser type", "browser select", "browser fill", "browser act"] },
  { words: "clicked|pressed|tapped", by: ["browser click", "browser press", "browser act"] },
  { words: "(?:signed|logged) (?:you |them )?in", by: ["browser type", "browser click", "browser press", "browser act"] },
  {
    words: "opened|went to|navigated to|loaded|visited",
    by: ["browser open", "browser tabs", "browser click", "browser press", "browser back", "browser forward", "browser reload", "browser act"],
  },
];

const STEP_WORDS = BROWSER_STEPS.map(({ words }) => words).join("|");
// Who takes the step: "I", "I've" or "just"; or nobody, in a sentence that starts with a step, after at most a word such as "Done:".
const TAKER = String.raw`(?:\bi(?:'ve| have)?|(?:^|, )just)(?: (?:just|also|then|now|gone ahead and))? |^(?:(?:ok|okay|done|all done|so far|update|right|great|perfect|alright)[,:;!.—–-]*\s+)?(?=(?:${STEP_WORDS})\b)`;
// One step after another: "and", "then" or a comma before it.
const AFTER = String.raw`(?:.*?(?:,|\band|\bthen),? (?:then |also |just )?)?`;

const BROWSER_CLAIMS = BROWSER_STEPS.map(({ words, by }) => ({ claim: new RegExp(`(?:${TAKER})${AFTER}(?:${words})\\b`), by }));

/**
 * Whether `text`, a browser task's message to the person, says it typed, filled, clicked, pressed, opened or signed in when no command of the
 * run that does so succeeded: `acted` names the run's actions that did something and succeeded, as `<namespace> <action>`. Help and an
 * error succeed at nothing.
 */
export function claimsBrowserStep(text: string, acted: ReadonlySet<string>): boolean {
  const claimed = BROWSER_CLAIMS.filter(({ by }) => !by.some((action) => acted.has(action)));
  return sentencesOf(text).some((sentence) => claimed.some(({ claim }) => claim.test(sentence)));
}

// A sentence that tells of an earlier turn ("yesterday", "before") recaps what is, and a question claims nothing.
const RECAP = /\b(?:yesterday|last (?:week|night|month|time)|earlier|ago|before|already)\b/;

/** The sentences of `text` that could claim something was done in this turn: `sentencesOf`'s, recaps of earlier turns left out. */
function claimSentences(text: string): string[] {
  return sentencesOf(text).filter((sentence) => !RECAP.test(sentence));
}

/**
 * The sentences of `text` that could claim something, words in quotes (the person's, or a message's) and questions left out. A sentence
 * ends at a line break or at punctuation before a space, so an address such as example.com stays in its sentence.
 */
function sentencesOf(text: string): string[] {
  const unquoted = normalized(text).replace(/"[^"]*"|“[^”]*”/g, " ");
  return unquoted
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "" && !sentence.endsWith("?"));
}

function normalized(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\blet me know\b/g, "");
}
