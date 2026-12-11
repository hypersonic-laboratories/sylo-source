// The one closed list of words that say an ask holds from now on, and the one that says it holds for this job alone. Read by `keepFact` (a standing quote is never refused
// as a one-off request), by the intake's own checks and by `keepInstruction`; no other list of the kind exists.

/** Words that make an ask a rule for later ("from now on", "next time", "whenever", "for things like this"). A preference word ("I prefer", "I need") is not one: it makes a fact, or is an ask. */
export const STANDING_CUE =
  /(?:^|[^\p{L}])(?:always|never|don['’]?t\s+ever|from\s+now\s+on|going\s+forward|next\s+time|in\s+(?:the\s+)?future|every\s+time|each\s+time|whenever|any\s*time|by\s+default|as\s+a\s+rule|when\s+i\s+(?:ask|send|forward|tell)|for\s+(?:things|anything)\s+like\s+(?:this|that)|things\s+like\s+(?:this|that))(?![\p{L}])/iu;

/** Words that make an ask for this job alone, which no mark of a model turns into a rule. */
export const ONE_OFF_CUE = /(?:^|[^\p{L}])(?:this\s+time|just\s+this\s+once|for\s+now|right\s+now|today|tonight)(?![\p{L}])/iu;

/** Whether `words` hold a standing cue. */
export const hasStandingCue = (words: string): boolean => STANDING_CUE.test(words);

/** Whether `words` hold a one-off cue and no standing one. */
export const isOneOff = (words: string): boolean => ONE_OFF_CUE.test(words) && !STANDING_CUE.test(words);

/** What an instruction may not name: paying, a card, a password, a secret code, the Vault or the approval of either. "code" is a rail by default, and only its software sense ("Sylo Code", "code tasks", "a code session") is not, so an unlisted wording is refused rather than let through. */
export const RAIL =
  /(?:^|[^\p{L}])(?:pay(?:s|ing|ment|ments|ed)?(?!\s+(?:close\s+)?attention)|cards?|credit(?!\s+(?:to|for)\b)|debit|passwords?|passcodes?|pins?|vault|wallet|approv\w*|authori[sz]\w*|checkout|buy(?:s|ing)?|purchas\w*|order(?:s|ed|ing)?(?!\s+(?:of|to|by)\b)|spend(?:s|ing)?(?!\s+(?:more\s+|less\s+|some\s+|too\s+much\s+)?(?:time|effort|energy|a\s+(?:little|lot|minute|moment|while))\b)|book(?:s|ing)?\s+(?:and\s+pay|with\s+my)|cvv|cvc|otp|2fa|visa|mastercard|amex|american\s+express|discover|apple\s+pay|google\s+pay|paypal|venmo|zelle|logins?|(?:log|sign)[\s-]?in\s+(?:details|credentials|info\w*)|my\s+(?:log|sign)[\s-]?in\b|credentials?|settl(?:e|es|ed|ing)|wir(?:e|es|ed|ing)\s+(?:\p{L}+\s+){0,2}?(?:money|funds|cash)|transfer(?:s|red|ring)?\s+(?:\p{L}+\s+){0,2}?(?:money|funds|cash)|send(?:s|ing)?\s+(?:\p{L}+\s+){0,2}?(?:money|funds|cash)|(?:pay|pays|paying|clear|clears|clearing)\s+(?:\p{L}+\s+){0,3}?invoices?|(?<!(?:sylo|claude|source|write|writes|writing|wrote|review|reviews|reviewing|ship|ships)\s)codes?(?!\s+(?:sessions?|reviews?|base|repos?|changes?|folders?|tasks?|work|fix(?:es)?|issues?|bugs?|requests?|questions?|projects?|edits?|problems?|stuff|things|help)\b))(?![\p{L}])/iu;

/** Whether the words name a rail code holds. */
export const namesRail = (words: string): boolean => RAIL.test(words);

/** Words that grant a permission over a rail: skip the person's confirmation, or use their card or account on their own. */
const GRANTS =
  /(?:without|don['’]?t|do\s+not|no\s+need\s+to|never|stop)\s+(?:\p{L}+\s+){0,3}?(?:ask|confirm|approv|verif|prompt)\w*|\bwithout\s+(?:\p{L}+\s+){0,2}?(?:check|verif)\w*|\bauto-?pay\b|\b(?:use|charge|spend|pay\s+with|put\s+it\s+on)\s+(?:my|their|the)\s+(?:\p{L}+\s+){0,2}(?:card|account|wallet)|\b(?:wants?|wanted)\s+(?:their|the)\s+(?:\p{L}+\s+){0,2}(?:card|account)\s+(?:used|charged)/iu;

/** Whether `words` grant a permission to pay, spend or skip a confirmation: a rail named with the skipping of its approval. Never a fact, never an instruction. */
export const grantsOverRail = (words: string): boolean => RAIL.test(words) && GRANTS.test(words);

/** A sentence that is only an acknowledgement: the closed list of "got it", "noted", "done", "okay", "sure", "will do", "understood", "of course", "sounds good", "perfect" and "all right", alone or together. */
const ACKNOWLEDGEMENT =
  /^(?:[\s,;:.!\u2026-]*(?:got\s+it|noted|done|okay|ok|sure|will\s+do|understood|of\s+course|sounds\s+good|perfect|all\s+right|alright))+[\s,;:.!\u2026-]*$/iu;

/** Whether `sentence` is only an acknowledgement. */
export const isAcknowledgement = (sentence: string): boolean => ACKNOWLEDGEMENT.test(sentence);

/** Words that change or take back an instruction already kept ("forget that", "make it 8pm", "instead"). Asks the writer only while the list holds a line: with nothing kept they are ordinary chat. */
export const CHANGE_CUE =
  /(?:^|[^\p{L}])(?:forget\s+(?:that|it|about\s+(?:that|it))|change\s+(?:it|that)\s+to|make\s+it|instead|stop\s+doing|stop\s+[\p{L}'’]+ing|(?:don['’]?t|do\s+not|no)\s+(?:need\s+to\s+)?(?:do|doing)\s+(?:that|it)\s+any\s?more|never\s+mind\s+(?:that|it))(?![\p{L}])/iu;

/**
 * The whole message is a bare forget ("forget that", "forget it", "forget about that"), after a lead-in that only softens or takes back ("okay", "please",
 * "actually", "oh wait", "no", "sorry", "on second thought"), and before at most one statement of why that asks for nothing ("I don't want it written down
 * anywhere", "it's private"). A tail that asks a question or for something else ("and book me a flight", "I want to book a flight", "what's the weather?")
 * makes it no bare forget: the message holds more than the forget.
 */
const BARE_FORGET =
  /^[\s,;:.!\u2026-]*(?:(?:ok(?:ay)?|please|actually|oh|ah|wait|hmm|no|nah|nope|sorry|on\s+second\s+thoughts?)[,\s.!\u2026-]+)*forget\s+(?:that|it|about\s+(?:that|it))(?:[,\s]+please)?(?:[\s,;:.!\u2026-]+(?:i|i['’](?:d|m|ve)|it['’]?s|that['’]?s|please|thanks|thank\s+you)(?![\p{L}])[^?]*)?[\s,;:.!\u2026-]*$/iu;
/** A tail that asks for something after all: "I want to", "I'd like", "can you", a request verb. */
const ASKS_AFTER =
  /(?:^|[^\p{L}])(?:want\s+to|need\s+to|would\s+like|['’]d\s+like|can\s+you|could\s+you|will\s+you|would\s+you|remind|book|find|send|add|set|make|schedule|search|look\s+up)(?![\p{L}])/iu;
/** The most words a bare forget with its lead-in and its why holds. */
const BARE_FORGET_WORDS = 20;

/** Whether `words` are only a bare forget phrase, with at most a soft lead-in and a why that asks for nothing. */
export const isBareForget = (words: string): boolean => {
  const trimmed = words.trim();
  if (trimmed.split(/\s+/u).length > BARE_FORGET_WORDS || !BARE_FORGET.test(trimmed)) {
    return false;
  }
  const after = trimmed.replace(/^[\s\S]*?forget\s+(?:that|it|about\s+(?:that|it))/iu, "");
  return !ASKS_AFTER.test(after);
};

/** Whether `words` hold a forget word. */
export const hasForgetWord = (words: string): boolean => /(?:^|[^\p{L}])forget(?![\p{L}])/iu.test(words);

/** A sentence that claims a standing instruction was kept or dropped. Only code confirms or drops standing behaviour, so with no receipt these sentences are cut from the model's reply. */
export const CLAIM =
  /standing\s+(?:rule|instruction|preference)|(?:kept|saved|made|held)\s+(?:it|that|this)\s+(?:as\s+)?(?:a\s+|my\s+|your\s+)?(?:standing|rule)|I['’]?ll\s+(?:always|never|remember\s+(?:that|this))|I['’]?ll\s+(?:\p{L}+\s+){1,4}from\s+now\s+on|from\s+now\s+on,?\s+I['’]?ll|(?:dropped|forgotten|removed)\s+(?:it|that)\b|I['’]?ve\s+dropped/iu;

/** Whether `sentence` is a claim of a kept or dropped standing instruction. */
export const isClaim = (sentence: string): boolean => CLAIM.test(sentence);

/**
 * Words that ask their Sylo not to keep what they said: "don't keep it", "please don't save that", "I don't want it saved anywhere", "don't write this down",
 * "off the record", and "forget everything you know about him" (the turn that says it keeps nothing new about him). A thing they don't keep ("I don't keep pets", "don't keep cash at home") names no it, that or this, and is a fact like any other.
 */
const NOT_TO_KEEP =
  /(?:^|[^\p{L}])(?:(?:don['’]?t|do\s+not|never)\s+(?:keep|save|store|remember|note|record|write\s+down)\s+(?:it|that|this|them|these|those|anything|any\s+of\s+(?:it|this|that))(?![\p{L}])|(?:don['’]?t|do\s+not)\s+(?:keep|save|store|write)\s+(?:it|that|this)\s+down|(?:don['’]?t|do\s+not)\s+want\s+(?:it|that|this|them|anything)\s+(?:saved|kept|stored|written\s+down|remembered|noted|recorded)|(?:not|never)\s+(?:to\s+)?be\s+(?:saved|kept|stored|written\s+down|remembered)|off\s+the\s+record|forget\s+(?:everything|all|anything)\s+(?:[\p{L}'’]+\s+){0,4}?about(?![\p{L}]))/iu;

/** Whether `words` ask their Sylo not to keep what they said (`NOT_TO_KEEP`). */
export const asksNotToKeep = (words: string): boolean => NOT_TO_KEEP.test(words);
