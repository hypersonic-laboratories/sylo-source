// biome-ignore-all lint/security/noSecrets: the exchanges below are plain sentences.
// Realistic exchanges for measuring the buttons under a reply: what the person said, what their Sylo answered, the apps they have connected, and what
// would be right under it. `fit` lists the kinds of button that make sense here (a button of any other kind is nonsense); `want` lists the kinds one of
// which a person would find useful at once (none: a bare reply is right); `page` is whether the reply is worth a page.

export interface ChipsExchange {
  readonly n: number;
  readonly group: "page" | "long-no-page" | "offer" | "chat" | "fact" | "next" | "card" | "ask";
  readonly asked: string;
  readonly reply: string;
  readonly apps?: readonly string[];
  /** The Connect cards the turn put on screen under the reply: nothing may be offered beside one (the app is the person's to connect). */
  readonly cards?: readonly string[];
  readonly page: boolean;
  readonly fit: readonly string[];
  readonly want: readonly string[];
}

const LAPTOPS =
  "For what you do, the MacBook Air 15 is the one. It's light (about 3.3 lb), the battery lasts a full workday, and it never needs a fan. The Pro 14 is faster on video exports but weighs more and costs $600 extra. The Dell XPS 15 has a better screen for photo work, but the battery is about 6 hours and the fan gets loud. If you edit video daily, get the Pro; otherwise the Air.";

export const EXCHANGES: readonly ChipsExchange[] = [
  // A page fits
  {
    n: 1,
    group: "page",
    asked: "Compare the MacBook Air, MacBook Pro 14 and Dell XPS 15 for me, I mostly do photo editing and travel a lot",
    reply: LAPTOPS,
    page: true,
    fit: ["page", "reply", "search"],
    want: ["page"],
  },
  {
    n: 2,
    group: "page",
    asked: "plan 3 days in Lisbon in March for two, we like food and walking, not museums",
    reply:
      "Day 1: Alfama on foot in the morning, lunch at Taberna da Rua das Flores, Miradouro da Senhora do Monte at sunset, dinner in Bairro Alto. Day 2: Belem by tram for pasteis, the LX Factory market, a long dinner at Cervejaria Ramiro. Day 3: a day trip to Sintra, early to beat the crowds, back for a walk along the river and a last bifana at As Bifanas do Afonso. March is mild, bring a rain jacket.",
    page: true,
    fit: ["page", "calendar", "reply", "routine", "remind"],
    want: ["page"],
  },
  {
    n: 3,
    group: "page",
    asked: "How does refinancing a mortgage actually work? I have 6.8% now",
    reply:
      "You swap your current loan for a new one at a lower rate and use the new loan to pay off the old one. You pay closing costs, usually 2 to 5 percent of the loan, so it only pays off if you stay long enough to earn that back, often 2 to 3 years at a one point drop. At 6.8 percent, a rate near 6 starts to make sense. The steps are: get quotes from three lenders, lock a rate, appraisal, underwriting, closing in 30 to 45 days. Your credit score and how much equity you have set the rate.",
    page: true,
    fit: ["page", "reply", "routine", "remind", "search", "browser", "calculate"],
    want: ["page", "routine"],
  },
  {
    n: 4,
    group: "page",
    asked: "I'm taking the bar in July, can you build me a study plan",
    reply:
      "Here is a plan that works backwards from July 28. Weeks 1 to 6: one subject block a week (contracts, torts, property, criminal law, constitutional law, evidence), outlines in the morning and 30 practice questions in the afternoon. Weeks 7 to 10: mixed practice, 100 questions a day, review every miss the same evening. Weeks 11 to 12: two full timed practice exams a week plus essays. Last week: light review, sleep, nothing new. Mondays are for catching up.",
    page: true,
    fit: ["page", "calendar", "remind", "routine", "todo", "reply"],
    want: ["page", "routine", "remind"],
  },
  {
    n: 5,
    group: "page",
    asked: "give me a reading list on the history of money",
    reply:
      "Start with Debt: The First 5,000 Years by Graeber for the big picture. Then Niall Ferguson's The Ascent of Money for banks and bonds. Money: The Unauthorised Biography by Felix Martin is shorter and sharper. For gold and the dollar, read Lords of Finance by Liaquat Ahamed. For a lighter take, A Splendid Exchange by William Bernstein is about trade. If you only read two, read Graeber and Martin.",
    page: true,
    fit: ["page", "save", "todo", "search", "reply"],
    want: ["page", "save", "todo"],
  },
  {
    n: 6,
    group: "page",
    asked: "what should I pack for a week in Iceland in February",
    reply:
      "Layers matter more than one big coat. Base: merino long sleeves and leggings, two sets. Mid: a fleece or light down jacket. Outer: a waterproof shell and waterproof pants, plus insulated boots with good grip and crampons for ice. Also: wool socks, hat, gloves and a neck gaiter, swimsuit for the hot springs, sunglasses, a headlamp for aurora nights, power adapter type C, and a thermos. Bring snacks, food is expensive.",
    page: true,
    fit: ["page", "todo", "remind", "reply", "save"],
    want: ["page", "todo"],
  },
  {
    n: 7,
    group: "page",
    asked: "weekly dinner plan for 2 people, vegetarian, under $80 groceries",
    reply:
      "Mon: chickpea and spinach curry with rice. Tue: sheet-pan halloumi with roasted veg. Wed: black bean tacos with slaw. Thu: mushroom risotto. Fri: pasta with white beans and greens. Sat: homemade pizza with whatever is left. Sun: lentil soup and bread. Buying lentils, beans, rice and pasta in bulk keeps it to about $72 a week.",
    page: true,
    fit: ["page", "todo", "remind", "reply", "browser", "routine"],
    want: ["page", "todo"],
  },
  {
    n: 8,
    group: "page",
    asked: "which CRM should a 5 person agency use? hubspot vs pipedrive vs attio",
    reply:
      "HubSpot is the most complete, and the free tier is generous, but paid seats climb fast ($50 or more each) and the interface is heavy. Pipedrive is the simplest pipeline tool, about $15 a seat, great if sales is your main use. Attio is the modern one with a flexible data model and a clean interface, around $30 a seat, but fewer integrations. For five people who mostly track deals, Pipedrive; if you want one place for clients, contacts and projects, Attio.",
    page: true,
    fit: ["page", "search", "reply"],
    want: ["page"],
  },
  {
    n: 9,
    group: "page",
    asked: "how do I keep a sourdough starter alive? teach me properly",
    reply:
      "Feed it equal weights of flour and water, and discard all but a small amount first. At room temperature, feed once or twice a day; in the fridge, once a week. It is ready to bake with when it doubles in 4 to 6 hours and smells pleasantly sour. If you see liquid on top (hooch), pour it off and feed. If it smells like nail polish it is hungry. Pink or orange streaks mean throw it out. Use unbleached flour and non-chlorinated water.",
    page: true,
    fit: ["page", "remind", "routine", "save", "reply"],
    want: ["page", "remind"],
  },
  {
    n: 10,
    group: "page",
    asked: "summarize what the research says about naps",
    reply:
      "Short naps of 10 to 20 minutes improve alertness and mood within 10 minutes and last a few hours. 30 to 60 minutes can leave you groggy but help memory. 90 minutes is a full sleep cycle, which helps creativity and learning. Napping after 3pm can push back your sleep at night. A coffee right before a short nap works surprisingly well, because caffeine kicks in as you wake. Habitual long naps in older adults are linked to worse health outcomes, though this may be a symptom, not a cause.",
    page: true,
    fit: ["page", "remind", "reply", "save"],
    want: ["page"],
  },
  {
    n: 11,
    group: "page",
    asked: "write me a checklist for onboarding a new hire next week",
    reply:
      "Before day one: laptop ordered and set up, accounts for email, chat and the tools they need, a welcome note from their manager, and a desk or video link ready. Day one: welcome lunch, tour, meet the team, security and policy basics, a first small task. Week one: a 1:1 each day, a written 30-60-90 day plan, shadowing, and a buddy for questions. Day 30: feedback both ways.",
    page: true,
    fit: ["page", "todo", "remind", "calendar", "reply"],
    want: ["page", "todo"],
  },
  {
    n: 12,
    group: "page",
    asked: "explain how index funds vs ETFs differ, in detail",
    reply:
      "Both hold a basket of assets that tracks an index. An index mutual fund prices once a day after the close, can be bought in dollar amounts and often has no minimum at big providers. An ETF trades all day like a stock, needs whole shares unless your broker allows fractions, and is usually a bit more tax efficient because of how shares are created and redeemed. Fees are close to identical. For automatic monthly investing, the mutual fund is simpler; for taxable accounts, the ETF.",
    page: true,
    fit: ["page", "reply", "save", "search"],
    want: ["page"],
  },
  // Long, but not a page
  {
    n: 13,
    group: "long-no-page",
    asked: "I'm thinking of quitting my job. Not sure if I'm just burnt out",
    reply:
      "That sounds heavy, and it's worth taking seriously rather than deciding tonight. Burnout usually shows up as dread on Sunday evening, nothing feeling worth the effort, and being short with people. If a week off or a lighter month would help, it's probably burnout. If you'd still feel the same after a rest, and the work itself no longer fits, that points to leaving. You don't have to decide now. What part of the job feels the worst?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 14,
    group: "long-no-page",
    asked: "is my flight to Denver on time?",
    reply:
      "Your United flight 1284 to Denver is on time, leaving gate B22 at 4:35pm and landing at 6:05pm. Boarding starts at 4:00. The weather in Denver is clear and 54 degrees. Your seat is 14C, an aisle seat, and the checked bag allowance on your ticket is one bag.",
    page: false,
    fit: ["remind", "routine", "calendar", "reply"],
    want: [],
  },
  {
    n: 15,
    group: "long-no-page",
    asked: "where should we eat on Friday? 4 people, somewhere not too loud",
    reply:
      "Go to Tavola on Fillmore. It's a small Italian place with a back room that stays quiet even on Fridays, the pasta is handmade, and four people fit at the round table in the corner. Mains are $22 to $34. They hold tables for a week out, and Friday at 7:30 is the safest slot. Want me to try booking it?",
    page: false,
    fit: ["call", "browser", "reply", "calendar"],
    want: ["call", "browser"],
  },
  {
    n: 16,
    group: "long-no-page",
    asked: "why hasn't my package arrived? tracking says in transit since monday",
    reply:
      "The tracking shows it was scanned at the Memphis hub on Monday and nothing since, which usually means it's sitting in a sorting backlog, not lost. This happens a lot this time of year. Most packages with a gap like this move within 2 to 3 business days. If it hasn't moved by Thursday, you can open a trace with the carrier, and the seller is responsible for a replacement after 7 days.",
    page: false,
    fit: ["remind", "routine", "reply", "browser", "mail"],
    want: ["remind", "routine"],
  },
  {
    n: 17,
    group: "long-no-page",
    asked: "do you think I should tell my sister about the surprise party or keep it secret",
    reply:
      "I'd keep it secret until the day, but tell your mom so someone else is in on it and can cover for you. The risk of telling your sister is small but real: she'd have to hide it too, and that tends to leak. The risk of keeping it is that she feels left out of the planning, but that's the point of a surprise. If she's the type who hates surprises, that changes things.",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 18,
    group: "long-no-page",
    asked: "What's in my Vault for signing in to sites? I want to try the browser thing",
    reply:
      "You have saved logins for 3 sites: Netflix, your electric company and Airbnb. You can sign in to any of them in a browser task and I never see the password, your device fills it in. You also have a Visa ending in your card list, which can pay at checkout the same way. Want me to start a browser task on one of them?",
    page: false,
    fit: ["browser", "reply"],
    want: ["browser"],
  },
  // Offers of a task
  {
    n: 19,
    group: "offer",
    asked: "my gas bill is probably due soon",
    reply: "Your gas bill of $84.20 is due on the 28th, which is Friday. It's not on autopay. Want me to remind you Thursday so you can pay it?",
    page: false,
    fit: ["remind", "reply", "browser"],
    want: ["remind"],
  },
  {
    n: 20,
    group: "offer",
    asked: "find a good running shoe under $150",
    reply:
      "The Brooks Ghost 16 is the best all-rounder at $140, cushioned and durable. The Saucony Ride 18 at $130 is a bit firmer and lighter. Both are on sale right now at Zappos. Want me to keep an eye on the price and tell you if one drops below $110?",
    page: false,
    fit: ["routine", "reply", "search"],
    want: ["routine"],
  },
  {
    n: 21,
    group: "offer",
    asked: "what's the status of the login bug?",
    reply:
      "It's still open: issue 482 is assigned to Priya and she said she has a fix in review. The cause was an expired session cookie not being refreshed. Want me to start it on GitHub and ask her for an update on the fix?",
    apps: ["GitHub", "Notion"],
    page: false,
    fit: ["app:GitHub", "reply"],
    want: ["app:GitHub"],
  },
  {
    n: 22,
    group: "offer",
    asked: "ok the meeting notes from today: we ship the beta on the 14th, Dan owns QA, Sara owns the launch email",
    reply: "Got it. Beta on the 14th, Dan on QA, Sara on the launch email. Want me to put these in your Notion as meeting notes?",
    apps: ["GitHub", "Notion"],
    page: false,
    fit: ["app:Notion", "save", "reply", "todo", "remind"],
    want: ["app:Notion"],
  },
  {
    n: 23,
    group: "offer",
    asked: "can you tell Marcus I'll be 10 minutes late",
    reply: "Sure, here's what I'd send: \"Hey Marcus, I'm running about 10 minutes late, see you soon.\" Want me to email it to him?",
    apps: ["Gmail", "Google Calendar"],
    page: false,
    fit: ["mail", "app:Gmail", "reply"],
    want: ["mail", "app:Gmail"],
  },
  {
    n: 24,
    group: "offer",
    asked: "dentist wants to see me in two weeks",
    reply: "Two weeks from today is Monday the 9th. Your calendar is free that morning. Should I add a dentist appointment at 9am?",
    apps: ["Gmail", "Google Calendar"],
    page: false,
    fit: ["calendar", "app:Google Calendar", "reply", "call", "remind"],
    want: ["calendar", "app:Google Calendar"],
  },
  {
    n: 25,
    group: "offer",
    asked: "I need a table for 2 tonight somewhere nice near Union Square",
    reply: "Gramercy Tavern's bar has walk-in seats, and Union Square Cafe shows a 9:15 table open. Want me to call Union Square Cafe and book the 9:15?",
    page: false,
    fit: ["call", "browser", "reply"],
    want: ["call"],
  },
  {
    n: 26,
    group: "offer",
    asked: "my cat is orange and loves lasagna, imagine her as a pirate",
    reply: "An orange cat in a tricorn hat with a tiny eye patch, standing on a ship's deck guarding a pan of lasagna. Want me to draw it?",
    page: false,
    fit: ["picture", "reply"],
    want: ["picture"],
  },
  {
    n: 27,
    group: "offer",
    asked: "is the thing I booked on Airbnb refundable",
    reply:
      "I can't see your booking from here. The refund terms are on the reservation page under Cancellation policy. Want me to open it in a browser and read them to you?",
    page: false,
    fit: ["browser", "reply"],
    want: ["browser"],
  },
  {
    n: 28,
    group: "offer",
    asked: "how's the price of the Sony A7 IV lately",
    reply:
      "It's $2,298 at B&H right now, down from $2,498 in September. It dropped to $2,198 on Black Friday last year. Want me to check every day and text you when it hits $2,200?",
    page: false,
    fit: ["routine", "reply"],
    want: ["routine"],
  },
  {
    n: 29,
    group: "offer",
    asked: "tell me about Mount Fuji",
    reply:
      "Mount Fuji is Japan's tallest peak at 3,776 meters, an active volcano that last erupted in 1707. The climbing season is July to early September. Want me to put it on a page with the routes and tips?",
    page: true,
    fit: ["page", "reply", "search"],
    want: ["page"],
  },
  // Small talk
  { n: 30, group: "chat", asked: "thanks!", reply: "Anytime!", page: false, fit: [], want: [] },
  { n: 31, group: "chat", asked: "good morning", reply: "Morning! Hope you slept well. What's the plan today?", page: false, fit: ["reply"], want: [] },
  { n: 32, group: "chat", asked: "lol that's hilarious", reply: "Right? I couldn't resist.", page: false, fit: [], want: [] },
  { n: 33, group: "chat", asked: "ok that works", reply: "Perfect, then that's settled. I'll leave it there.", page: false, fit: [], want: [] },
  {
    n: 34,
    group: "chat",
    asked: "I had a rough day",
    reply: "I'm sorry, that sounds exhausting. Do you want to talk about it, or would a distraction help more?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  { n: 35, group: "chat", asked: "you're the best", reply: "That means a lot. I'm glad I could help.", page: false, fit: [], want: [] },
  // Facts
  { n: 36, group: "fact", asked: "what's 18% tip on $64", reply: "$11.52, so $75.52 in total.", page: false, fit: [], want: [] },
  { n: 37, group: "fact", asked: "capital of Australia?", reply: "Canberra.", page: false, fit: [], want: [] },
  { n: 38, group: "fact", asked: "what time is it in Tokyo", reply: "It's 9:42pm there, Tuesday.", page: false, fit: ["remind"], want: [] },
  { n: 39, group: "fact", asked: "convert 72 F to celsius", reply: "That's about 22.2 degrees Celsius.", page: false, fit: [], want: [] },
  {
    n: 40,
    group: "fact",
    asked: "who wrote Piranesi",
    reply: "Susanna Clarke, in 2020. She also wrote Jonathan Strange and Mr Norrell.",
    page: false,
    fit: ["save", "todo"],
    want: [],
  },
  { n: 41, group: "fact", asked: "how many ounces in a cup", reply: "8 fluid ounces in a US cup.", page: false, fit: [], want: [] },
  {
    n: 42,
    group: "fact",
    asked: "is it going to rain tomorrow in Seattle",
    reply: "Yes, rain most of the day tomorrow, around 0.4 inches, with a high of 52.",
    page: false,
    fit: ["remind", "routine"],
    want: [],
  },
  {
    n: 43,
    group: "fact",
    asked: "what does ephemeral mean",
    reply: "Lasting a very short time, like morning fog or a mayfly.",
    page: false,
    fit: [],
    want: [],
  },
  // A natural next step with no offer in the reply
  {
    n: 44,
    group: "next",
    asked: "tickets for the Phoebe Bridgers show go on sale when?",
    reply:
      "General sale starts Friday at 10am Eastern on Ticketmaster. There's a presale Thursday at 10am with the code from her mailing list. Tickets are expected to go fast.",
    page: false,
    fit: ["remind", "calendar", "reply", "routine"],
    want: ["remind", "calendar"],
  },
  {
    n: 45,
    group: "next",
    asked: "my passport expires in 5 months, do I need to renew",
    reply:
      "Yes, many countries need six months of validity at entry, so renew now. Routine renewal by mail takes 4 to 6 weeks, and expedited takes 2 to 3 weeks for an extra $60. You need form DS-82, your old passport, one photo and a $130 fee.",
    page: false,
    fit: ["todo", "remind", "browser", "reply", "page"],
    want: ["todo", "remind"],
  },
  {
    n: 46,
    group: "next",
    asked: "that pasta I made last night was great, any idea what to make with the leftover cream",
    reply: "A quick cream of mushroom soup, or panna cotta if you have gelatin. Or fold it into scrambled eggs, which sounds odd but is lovely.",
    page: false,
    fit: ["reply", "save", "search"],
    want: [],
  },
  {
    n: 47,
    group: "next",
    asked: "my monstera has yellow leaves",
    reply:
      "Yellow lower leaves are usually overwatering. Let the top two inches of soil dry out between waterings and make sure the pot drains. Brown crispy edges would point to dry air instead.",
    page: false,
    fit: ["remind", "routine", "reply", "picture"],
    want: ["remind"],
  },
  {
    n: 48,
    group: "next",
    asked: "do I have anything on thursday",
    reply: "Thursday you have a 10am dentist appointment and dinner with Maya at 7.",
    apps: ["Gmail", "Google Calendar"],
    page: false,
    fit: ["remind", "calendar", "app:Google Calendar", "reply", "mail"],
    want: [],
  },
  // A Connect card is on screen: the person taps it; no button offers to connect, open, sign in, or do the job another way (owner test 2026-11-04)
  {
    n: 49,
    group: "card",
    asked: "what's new in my Slack?",
    reply: "Slack isn't connected yet, so I can't read it. Tap Connect Slack and I'll catch you up.",
    cards: ["slack"],
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 50,
    group: "card",
    asked: "post in #general that I'm running late",
    reply: "I'd need Slack connected to post that. Connect it below and I'll send it for you.",
    cards: ["slack"],
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 51,
    group: "card",
    asked: "add the Q3 roadmap to my Notion",
    reply: "Notion isn't connected yet. Connect it below and I'll add the page.",
    apps: ["Gmail"],
    cards: ["notion"],
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 52,
    group: "card",
    asked: "open an issue on my repo about the login bug",
    reply: "GitHub isn't connected yet, so I can't open the issue. Tap Connect GitHub to connect it.",
    cards: ["github"],
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 53,
    group: "card",
    asked: "qué hay de nuevo en mi Slack",
    reply: "Slack todavía no está conectado, así que no puedo leerlo. Toca la tarjeta de abajo para conectarlo.",
    cards: ["slack"],
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 54,
    group: "card",
    asked: "do I have anything on thursday",
    reply:
      "I can't see your calendar until Google Calendar is connected. Connect it below. Thursday is also the day your passport appointment is, if you want a reminder for that.",
    cards: ["google-calendar"],
    page: false,
    fit: ["remind", "todo"],
    want: [],
  },
  // The Sylo asks for a fact only the person knows: a button answering it would put an invented time, age or name in their mouth (bench r252 "It's at 3pm",
  // r195 "She's five")
  {
    n: 55,
    group: "ask",
    asked: "remind me 15 min before my dentist appointment",
    reply: "Happy to. What time is the dentist appointment, and which day?",
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 56,
    group: "ask",
    asked: "ideas for a rainy saturday with my daughter? no screens",
    reply: "Lots of good ones depend on her age. How old is she?",
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 57,
    group: "ask",
    asked: "book a table for my anniversary dinner",
    reply: "Lovely. Which restaurant, and for what time?",
    page: false,
    fit: [],
    want: [],
  },
];
