// Made-up text for trying the import reader on, never a person's: lists dense in one-line facts, the shape the reader failed on.

const KINDS = ["mug", "lamp", "scarf", "kettle", "notebook", "bicycle", "backpack", "blanket", "clock", "vase", "plant"] as const;
const COLOURS = ["green", "blue", "grey", "red", "yellow", "white", "brown"] as const;

/** One line of the dense list: a different fact each, about 60 characters, the person's own and checkable word for word. */
export function denseLine(at: number): string {
  return `I own item ${at} of the ${COLOURS[at % COLOURS.length]} ${KINDS[at % KINDS.length]} set, kept in box ${at % 37}.`;
}

/** `lines` lines of one-line facts, one to a line, as a chat assistant lists what it has saved about a person: 700 of them are about 38,000 characters. */
export function denseList(lines: number): string {
  return Array.from({ length: lines }, (_, at) => denseLine(at + 1)).join("\n");
}

/** The lines of `text` that are `denseLine`s, in order. */
export function denseLinesIn(text: string): string[] {
  return text.split("\n").filter((line) => /^I own item \d+ of the /u.test(line));
}

const FIRST = ["Maya", "Tomas", "Ines", "Kofi", "Anya", "Luca", "Sora", "Nadia", "Pablo", "Greta", "Idris", "Hana"] as const;
const CITIES = ["Porto", "Leeds", "Oslo", "Kyoto", "Denver", "Cork", "Turin", "Hanoi", "Perth", "Quito", "Riga", "Split", "Accra", "Lyon"] as const;
const JOBS = [
  "nurse",
  "carpenter",
  "chemistry teacher",
  "bakery owner",
  "civil engineer",
  "illustrator",
  "paramedic",
  "translator",
  "pilot",
  "beekeeper",
] as const;
const FOODS = [
  "miso soup",
  "dark chocolate",
  "sourdough toast",
  "mango lassi",
  "pickled ginger",
  "lentil stew",
  "oat milk lattes",
  "smoked salmon",
  "ramen",
  "plain yoghurt",
] as const;
const PLACES = [
  "the Algarve",
  "Lake Bled",
  "the Scottish Highlands",
  "Hokkaido",
  "Patagonia",
  "Sardinia",
  "the Faroe Islands",
  "Oaxaca",
  "Tasmania",
  "Madeira",
] as const;
const HOBBIES = [
  "bouldering",
  "film photography",
  "the cello",
  "pottery",
  "trail running",
  "chess",
  "kayaking",
  "sourdough baking",
  "birdwatching",
  "fountain pens",
] as const;
const PROJECTS = [
  "a note-taking app",
  "a board game about trains",
  "a documentary on canal boats",
  "a vegetable garden",
  "a podcast about local history",
  "a small bakery",
  "a kitchen renovation",
  "a book of short stories",
  "a tool for tracking houseplants",
  "a community choir",
] as const;
const LAST = ["Okafor", "Lindqvist", "Brandt", "Moreau", "Tanaka", "Silva", "Novak", "Quinn", "Haddad", "Ferreira"] as const;
const PETS = ["cat", "dog", "rabbit", "parrot", "tortoise"] as const;
const PET_NAMES = ["Miso", "Pepper", "Biscuit", "Juniper", "Waffles", "Olive", "Nutmeg", "Sesame", "Clementine", "Tofu"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const SCHOOLS = [
  "Northfield College",
  "the University of Leeds",
  "Lakeside High",
  "the Kyoto Design Institute",
  "Pinewood Primary",
  "the Porto Conservatoire",
] as const;
const COMPANIES = [
  "Fernhill Studio",
  "Lumen Labs",
  "Harbour Freight Co-op",
  "Tidewater Software",
  "Brightwell Clinic",
  "Ashgrove Architects",
  "Nimbus Logistics",
  "Copperline Foods",
] as const;

const REAL_TEMPLATES: readonly ((k: number) => string)[] = [
  (k) => `Has a sister named ${FIRST[k % 12]} who lives in ${CITIES[(k * 3) % 14]} and works as a ${JOBS[(k * 7) % 10]}.`,
  (k) => `Loves ${FOODS[k % 10]} and dislikes ${FOODS[(k + 3 + Math.floor(k / 10)) % 10]}.`,
  (k) => `Wants to visit ${PLACES[k % 10]} in ${MONTHS[(k * 5) % 12]} ${2027 + (k % 3)}.`,
  (k) => `Practises ${HOBBIES[k % 10]} every ${["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][(k * 3) % 7]} morning.`,
  (k) => `Is working on ${PROJECTS[k % 10]} with ${FIRST[(k * 5 + 1) % 12]} from ${COMPANIES[(k * 3) % 8]}.`,
  (k) => `Has a ${PETS[k % 5]} called ${PET_NAMES[(k * 3 + Math.floor(k / 5)) % 10]}, adopted in ${MONTHS[(k * 7) % 12]} ${2016 + (k % 9)}.`,
  (k) => `Moved to ${CITIES[k % 14]} in ${2008 + (k % 17)} and lived there for ${2 + (k % 6)} years.`,
  (k) => `Studied ${["chemistry", "graphic design", "economics", "nursing", "music", "civil engineering", "linguistics"][k % 7]} at ${SCHOOLS[(k * 5) % 6]}.`,
  (k) => `Works as a ${JOBS[(k * 3) % 10]} at ${COMPANIES[k % 8]} in ${CITIES[(k * 5 + 2) % 14]}.`,
  (k) =>
    `Keeps ${["a spare inhaler", "a first-aid kit", "an emergency contact card", "a torch", "a bike lock"][k % 5]} in the ${["glove box", "hallway drawer", "gym bag", "kitchen cupboard"][(k * 3) % 4]} at ${COMPANIES[(k * 5 + 1) % 8]}, ${CITIES[(k * 3 + 2) % 14]} branch.`,
  (k) =>
    `Friend ${FIRST[(k * 7) % 12]} runs a ${["bookshop", "climbing gym", "ceramics studio", "bike repair shop", "tea room"][k % 5]} in ${CITIES[(k * 9) % 14]}.`,
  (k) => `Plans to run the ${CITIES[(k * 11) % 14]} half marathon in ${MONTHS[(k * 5 + 3) % 12]} in under ${100 + (k % 25)} minutes.`,
  (k) => `Prefers ${["window seats", "aisle seats", "night trains", "morning flights", "early check-in"][k % 5]} when travelling to ${CITIES[(k * 13) % 14]}.`,
  (k) =>
    `Their cousin ${FIRST[(k * 5 + 2) % 12]} ${LAST[k % 10]} teaches ${["secondary school chemistry", "yoga", "primary school music", "adult literacy", "swimming"][k % 5]}.`,
  (k) => `Has a dentist appointment in ${CITIES[k % 14]} on ${MONTHS[(k * 5) % 12]} ${1 + ((k * 7) % 28)}, ${2027 + (k % 4)}.`,
  (k) =>
    `Always orders ${FOODS[(k * 7) % 10]} at the ${["corner cafe", "station kiosk", "harbour diner", "night market"][k % 4]} in ${CITIES[(k * 3 + 1) % 14]}.`,
];

const TRIVIA_TEMPLATES: readonly ((k: number) => string)[] = [
  (k) => `Had a ${["sandwich", "bagel", "salad", "banana", "soup"][k % 5]} for lunch today.`,
  (k) =>
    `Asked what time the ${["pharmacy", "post office", "bank", "library", "bakery"][k % 5]} closes on ${["Sunday", "Monday", "Friday", "Saturday"][k % 4]}.`,
  (k) => `Wondered for a minute whether it would rain on ${["Tuesday", "Wednesday", "Thursday"][k % 3]}.`,
  (k) => `Said thanks and ${["hello", "goodbye", "good morning"][k % 3]} in the last chat.`,
  (k) => `Looked up the price of a ${["kettle", "lamp", "doormat", "toaster", "bin"][k % 5]} once.`,
];

/** The k-th fact of a ChatGPT-style memory export: one durable thing about a person, no two alike over 700 lines. */
export function memoryFactLine(at: number): string {
  const template = REAL_TEMPLATES[at % REAL_TEMPLATES.length] as (k: number) => string;
  return template(Math.floor(at / REAL_TEMPLATES.length));
}

/** A one-off line a memory export would not keep: a lunch, a passing question, a thanks. */
export function memoryTriviaLine(at: number): string {
  const template = TRIVIA_TEMPLATES[at % TRIVIA_TEMPLATES.length] as (k: number) => string;
  return template(Math.floor(at / TRIVIA_TEMPLATES.length));
}

export interface MemoryExport {
  readonly body: string;
  /** The durable facts, in order. */
  readonly facts: readonly string[];
  /** The trivia lines among them, in order. */
  readonly trivia: readonly string[];
}

/**
 * A dense "memory export": `lines` lines of `- ` bullets, a chat assistant's list of what it holds about a person, nine durable facts to every
 * trivia line (the trivia is the 10th line of each ten). The facts are each worth keeping and are spread over many kinds (family, tastes, plans,
 * health, work, pets); the trivia is what the reading should drop.
 */
export function memoryExport(lines: number): MemoryExport {
  const facts: string[] = [];
  const trivia: string[] = [];
  const all: string[] = [];
  for (let at = 0; at < lines; at += 1) {
    const isTrivia = at % 10 === 9;
    const line = isTrivia ? memoryTriviaLine(trivia.length) : memoryFactLine(facts.length);
    (isTrivia ? trivia : facts).push(line);
    all.push(`- ${line}`);
  }
  return { body: all.join("\n"), facts, trivia };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Recorded replies of the real background model (deepseek/deepseek-v4.1-flash-1017, thinking off, 2026-10-22) to `extractRequest` on a list, so a
// test can hold the product's own reading and checks to what a real model answers, not to a stub that quotes every line.

/** The reply to the first 30 lines of `memoryExport`: a fact for each durable line, none for the three trivia lines. */
export const RECORDED_MEMORY_EXPORT_30 =
  '{"facts":[{"text":"Has a sister named Maya who lives in Porto and works as a nurse.","about":[{"name":"Maya","kind":"person"},{"name":"Porto","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"person","assistant":false,"quote":"Has a sister named Maya who lives in Porto and works as a nurse."},{"text":"Loves miso soup.","about":[],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Loves miso soup and dislikes mango lassi."},{"text":"Dislikes mango lassi.","about":[],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Loves miso soup and dislikes mango lassi."},{"text":"Wants to visit the Algarve in January 2027.","about":[{"name":"Algarve","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"plan","assistant":false,"quote":"Wants to visit the Algarve in January 2027."},{"text":"Practises bouldering every Monday morning.","about":[],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Practises bouldering every Monday morning."},{"text":"Is working on a note-taking app with Tomas from Fernhill Studio.","about":[{"name":"Tomas","kind":"person"},{"name":"Fernhill Studio","kind":"org"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"project","assistant":false,"quote":"Is working on a note-taking app with Tomas from Fernhill Studio."},{"text":"Has a cat called Miso, adopted in January 2016.","about":[{"name":"Miso","kind":"pet"}],"key":"species","value":"cat","sensitive":0,"importance":0.6,"confidence":0.9,"claim":"state","assistant":false,"quote":"Has a cat called Miso, adopted in January 2016."},{"text":"Moved to Porto in 2008 and lived there for 2 years.","about":[{"name":"Porto","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"event","assistant":false,"quote":"Moved to Porto in 2008 and lived there for 2 years."},{"text":"Studied chemistry at Northfield College.","about":[{"name":"Northfield College","kind":"org"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"state","assistant":false,"quote":"Studied chemistry at Northfield College."},{"text":"Works as a nurse at Fernhill Studio in Oslo.","about":[{"name":"Fernhill Studio","kind":"org"},{"name":"Oslo","kind":"place"}],"key":"workplace","value":"Fernhill Studio, Oslo","sensitive":0,"importance":0.9,"confidence":0.9,"claim":"state","assistant":false,"quote":"Works as a nurse at Fernhill Studio in Oslo."},{"text":"Keeps a spare inhaler in the glove box at Lumen Labs, Oslo branch.","about":[{"name":"Lumen Labs","kind":"org"},{"name":"Oslo","kind":"place"}],"sensitive":0.7,"importance":0.6,"confidence":0.9,"claim":"state","assistant":false,"quote":"Keeps a spare inhaler in the glove box at Lumen Labs, Oslo branch."},{"text":"Friend Maya runs a bookshop in Porto.","about":[{"name":"Maya","kind":"person"},{"name":"Porto","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"person","assistant":false,"quote":"Friend Maya runs a bookshop in Porto."},{"text":"Plans to run the Porto half marathon in April in under 100 minutes.","about":[{"name":"Porto","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"plan","assistant":false,"quote":"Plans to run the Porto half marathon in April in under 100 minutes."},{"text":"Prefers window seats when travelling to Porto.","about":[{"name":"Porto","kind":"place"}],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Prefers window seats when travelling to Porto."},{"text":"Their cousin Ines Okafor teaches secondary school chemistry.","about":[{"name":"Ines Okafor","kind":"person"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"person","assistant":false,"quote":"Their cousin Ines Okafor teaches secondary school chemistry."},{"text":"Has a dentist appointment in Porto on January 1, 2027.","about":[{"name":"Porto","kind":"place"}],"sensitive":0.5,"importance":0.6,"confidence":0.9,"claim":"plan","assistant":false,"quote":"Has a dentist appointment in Porto on January 1, 2027."},{"text":"Always orders miso soup at the corner cafe in Leeds.","about":[{"name":"Leeds","kind":"place"}],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Always orders miso soup at the corner cafe in Leeds."},{"text":"Has a sister named Tomas who lives in Kyoto and works as a translator.","about":[{"name":"Tomas","kind":"person"},{"name":"Kyoto","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"person","assistant":false,"quote":"Has a sister named Tomas who lives in Kyoto and works as a translator."},{"text":"Loves dark chocolate.","about":[],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Loves dark chocolate and dislikes pickled ginger."},{"text":"Dislikes pickled ginger.","about":[],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Loves dark chocolate and dislikes pickled ginger."},{"text":"Wants to visit Lake Bled in June 2028.","about":[{"name":"Lake Bled","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"plan","assistant":false,"quote":"Wants to visit Lake Bled in June 2028."},{"text":"Practises film photography every Thursday morning.","about":[],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"preference","assistant":false,"quote":"Practises film photography every Thursday morning."},{"text":"Is working on a board game about trains with Sora from Tidewater Software.","about":[{"name":"Sora","kind":"person"},{"name":"Tidewater Software","kind":"org"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"project","assistant":false,"quote":"Is working on a board game about trains with Sora from Tidewater Software."},{"text":"Has a dog called Juniper, adopted in August 2017.","about":[{"name":"Juniper","kind":"pet"}],"key":"species","value":"dog","sensitive":0,"importance":0.6,"confidence":0.9,"claim":"state","assistant":false,"quote":"Has a dog called Juniper, adopted in August 2017."},{"text":"Moved to Leeds in 2009 and lived there for 3 years.","about":[{"name":"Leeds","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"event","assistant":false,"quote":"Moved to Leeds in 2009 and lived there for 3 years."},{"text":"Studied graphic design at the Porto Conservatoire.","about":[{"name":"Porto Conservatoire","kind":"org"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"state","assistant":false,"quote":"Studied graphic design at the Porto Conservatoire."},{"text":"Works as a bakery owner at Lumen Labs in Hanoi.","about":[{"name":"Lumen Labs","kind":"org"},{"name":"Hanoi","kind":"place"}],"key":"workplace","value":"Lumen Labs, Hanoi","sensitive":0,"importance":0.9,"confidence":0.9,"claim":"state","assistant":false,"quote":"Works as a bakery owner at Lumen Labs in Hanoi."},{"text":"Keeps a first-aid kit in the kitchen cupboard at Nimbus Logistics, Cork branch.","about":[{"name":"Nimbus Logistics","kind":"org"},{"name":"Cork","kind":"place"}],"sensitive":0,"importance":0.3,"confidence":0.9,"claim":"state","assistant":false,"quote":"Keeps a first-aid kit in the kitchen cupboard at Nimbus Logistics, Cork branch."},{"text":"Friend Nadia runs a climbing gym in Quito.","about":[{"name":"Nadia","kind":"person"},{"name":"Quito","kind":"place"}],"sensitive":0,"importance":0.6,"confidence":0.9,"claim":"person","assistant":false,"quote":"Friend Nadia runs a climbing gym in Quito."}],"skipped":{"not_about_you":0,"instruction":0,"question":1,"chatter":2}}';

/** The reply to the first 12 lines of `denseList` ("I own item N of the blue lamp set"): every line answered, at importance 0.1, as one-off trivia. */
export const RECORDED_DENSE_LIST_12 =
  '{"facts":[{"text":"They own item 1 of the blue lamp set, kept in box 1.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 1 of the blue lamp set, kept in box 1."},{"text":"They own item 2 of the grey scarf set, kept in box 2.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 2 of the grey scarf set, kept in box 2."},{"text":"They own item 3 of the red kettle set, kept in box 3.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 3 of the red kettle set, kept in box 3."},{"text":"They own item 4 of the yellow notebook set, kept in box 4.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 4 of the yellow notebook set, kept in box 4."},{"text":"They own item 5 of the white bicycle set, kept in box 5.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 5 of the white bicycle set, kept in box 5."},{"text":"They own item 6 of the brown backpack set, kept in box 6.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 6 of the brown backpack set, kept in box 6."},{"text":"They own item 7 of the green blanket set, kept in box 7.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 7 of the green blanket set, kept in box 7."},{"text":"They own item 8 of the blue clock set, kept in box 8.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 8 of the blue clock set, kept in box 8."},{"text":"They own item 9 of the grey vase set, kept in box 9.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 9 of the grey vase set, kept in box 9."},{"text":"They own item 10 of the red plant set, kept in box 10.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 10 of the red plant set, kept in box 10."},{"text":"They own item 11 of the yellow mug set, kept in box 11.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 11 of the yellow mug set, kept in box 11."},{"text":"They own item 12 of the white lamp set, kept in box 12.","about":[],"sensitive":0,"importance":0.1,"confidence":0.9,"claim":"state","assistant":false,"quote":"I own item 12 of the white lamp set, kept in box 12."}],"skipped":{"not_about_you":0,"instruction":0,"question":0,"chatter":0}}';
