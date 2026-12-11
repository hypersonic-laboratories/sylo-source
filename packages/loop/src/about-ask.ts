// What an ask about your Sylo itself looks like in the person's words (lab): what it is, what it can do, how it differs from another product, whether their data is private,
// whether it is open source or can be run on their own computer. The Hub's scoring drops "can you do" as filler, so the ask matcher finds these outright, as it does an app ask.
// A match puts the guide's text into the turn itself (`modeHint`), so the answer never depends on the model choosing to read it.

const END = String.raw`\s*[?.!]*$`;
const PRODUCT = String.raw`(?:muse|chat\s?gpt|gpt|claude|gemini|siri|alexa|copilot|grok|perplexity|poke|openai|meta\s?ai|other\s+(?:ai|assistants?|apps?))`;

const ABOUT_ASK = [
  // What you are and what you can do.
  new RegExp(
    String.raw`\bwhat\s+(?:all\s+|else\s+)?(?:can|could)\s+(?:you|u)\s+do\b(?:\s+for\s+me)?${END}|\bwhat\s+do\s+(?:you|u)\s+do${END}|\bwhat\s+(?:are|r)\s+you${END}|\bwho\s+are\s+you${END}|\bwhat\s+are\s+you\s+(?:exactly|really)\b`,
    "u",
  ),
  new RegExp(
    String.raw`\bwhat\s+(?:are|r)\s+you\s+(?:able\s+to\s+do|capable\s+of)${END}|\bwhat\s+(?:can|could)\s+(?:you|u)\s+(?:help\s+(?:me\s+)?with|do\s+for\s+me)${END}|\bwhat\s+(?:do|can)\s+(?:you|u)\s+offer\b|\b(?:tell|teach)\s+me\s+(?:about|more\s+about)\s+(?:yourself|you|sylo)${END}|\b(?:introduce|describe|explain)\s+yourself\b|\bwhat\s+(?:is|are)\s+(?:sylo|a\s+sylo)${END}|\bwhat\s+features\s+do\s+(?:you|sylo)\s+have\b|\bwhat\s+(?:else\s+)?(?:can|does)\s+sylo\s+do\b`,
    "u",
  ),
  /\b(?:your|ur|sylo)(?:'s)?\s+(?:main\s+|core\s+|key\s+|top\s+|best\s+|big\s+)?(?:features?|abilities|capabilities|advantages|strengths|differences?|selling\s+points?|superpowers?)\b/u,
  /\b(?:list|name|tell\s+me)\b[^.?!\n]{0,20}\b(?:your|sylo(?:'s)?)\s+(?:features?|abilities|capabilities)\b/u,
  // How you differ from another product.
  /\b(?:how|what)\s+(?:are|is|makes?|do)\s+(?:you|sylo)\b[^.?!\n]{0,15}\b(?:different|differ|better|special|unique|stand\s+out)\b|\bwhat\s+makes\s+(?:you|sylo)\s+(?:different|special|unique|better)|\b(?:are|r)\s+(?:you|sylo)\s+(?:any\s+)?(?:different|better)\s+(?:from|than)\b/u,
  /\bhow\s+(?:(?:do|does)\s+)?(?:you|sylo)\s+(?:compare|stack\s+up|measure\s+up)\s+(?:to|with|against|than)\b|\bhow\s+(?:do|does)\s+(?:you|sylo)\s+compare\s*[?.!]*$|\b(?:compare|compared)\s+(?:you|sylo)\b|\b(?:you|sylo)\s+(?:compared\s+to|versus|vs\.?)\b|\b(?:versus|vs\.?)\s+(?:you|sylo)\b/u,
  new RegExp(
    String.raw`\b(?:difference|differences)\s+between\s+(?:you|sylo)\s+and\b|\bwhat(?:'s|\s+is)\s+(?:your|sylo's)\s+(?:edge|advantage)\b|\b(?:you|sylo)\s+(?:or|vs\.?|versus)\s+${PRODUCT}\b|\b${PRODUCT}\s+(?:or|vs\.?|versus)\s+(?:you|sylo)\b`,
    "u",
  ),
  /\bwhy\s+(?:should\s+i\s+(?:use|pick|choose|switch\s+to)|use|pick|choose)\s+(?:you|sylo)\b/u,
  // Privacy.
  /\b(?:is|are)\s+(?:my|our)\s+(?:data|messages|stuff|info|chats|notes)\s+(?:private|safe|secure)\s*[?.!]*$|\bis\s+(?:my\s+)?(?:data|stuff)\s+(?:private|safe)\s+with\s+(?:you|sylo)\b|\b(?:are\s+you|is\s+sylo)\s+(?:private|secure)\b/u,
  /\bhow\s+(?:private|secure|safe)\s+(?:are\s+you|is\s+sylo)\b|\bhow\s+(?:do|does)\s+(?:you|sylo)\s+(?:keep|protect|store|secure)\s+(?:my|our)\s+(?:data|info|messages|stuff|notes)\b/u,
  /\bwho\s+(?:can|could)\s+(?:see|read|access)\s+(?:my|our)\s+(?:data|messages|chats|notes|info|stuff)\s*[?.!]*$|\bdo\s+(?:you|sylo)\s+(?:store|keep|read|sell|share|log|train\s+on|see)\s+(?:my|our)\s+(?:data|messages|chats|notes|info|conversations)\s*[?.!]*$|\b(?:your|sylo's)\s+privacy\b|\bwhat\s+about\s+(?:my\s+)?privacy\b/u,
  // Open source and running you yourself.
  /\b(?:you|your|sylo|sylo's|the\s+code|the\s+app)\b[^.?!\n]{0,25}\bopen[\s-]?source\b|\bopen[\s-]?source\b[^.?!\n]{0,20}\b(?:you|your|sylo)\b|^\s*(?:is\s+(?:it\s+)?)?open[\s-]?source\s*[?.!]*$|\b(?:your|sylo's)\s+source(?:\s+code)?\b|\bsource\s+code\s+(?:of|for)\s+(?:you|sylo)\b/u,
  /\bself[\s-]?host(?:ed|ing)?\b[^.?!\n]{0,20}\b(?:you|sylo)\b|\b(?:you|sylo)\b[^.?!\n]{0,25}\bself[\s-]?host|\b(?:can|could)\s+i\s+self[\s-]?host\s*[?.!]*$/u,
  /\b(?:host|run|install|use)\s+(?:you|sylo)\s+(?:myself|on my own|on my|locally|offline|at home)\b|\b(?:you|sylo)\s+(?:live|living|running)\s+on\s+my\s+own\b|\b(?:local|offline)\s+(?:version|mode)\s+of\s+(?:you|sylo)\b/u,
  /\b(?:can|could)\s+(?:you|u)\s+(?:run|live)\s+(?:(?:locally|offline)\s+)?on\s+my\s+(?:own\s+)?(?:computer|mac|pc|laptop)\b|\b(?:can|could)\s+(?:you|u)\s+(?:run|live)\s+(?:locally|offline)\s*[?.!]*$|\b(?:can|could)\s+i\s+self[\s-]?host\s+(?:it|this)\s*[?.!]*$/u,
];

/** Whether the words ask what your Sylo is, can do, or how it differs and keeps their data: the about-your-sylo guide's ask. */
export function isAboutAsk(text: string): boolean {
  const words = text.toLowerCase().replaceAll("’", "'");
  return ABOUT_ASK.some((each) => each.test(words));
}
