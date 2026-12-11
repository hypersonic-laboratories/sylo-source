/**
 * The starter ideas: what your Sylo offers a person on their first day, before it has anything of theirs to go on. Seed data, shown by the app itself
 * (./live.ts) under the ideas your Sylo has written, and only until the person's own ideas take over (`startersFor`), so a new account opens on a long list
 * to pick from rather than five. Each one works with nothing connected, except the three that say what they connect first, and each runs on a command or a
 * Hub skill that exists today (`uses`, `skill`: the tests check both). They are grouped by the same sections as every idea, so the pills filter them.
 *
 * Voice: the offer in the first person, one outcome, short and plain; the body is what I do, in four lines or fewer on a phone. Nothing is sent, bought or
 * booked without the person's yes, and no starter says it will.
 */
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";

import type { Idea, IdeaSection, IdeasPhase } from "./shape";

/** What a starter needs before it can do its job: nothing, or the one connection it names first. */
export type StarterNeeds = "nothing" | "email" | "calendar";

export type Starter = {
  /** The idea's id on the list and in the address of its sheet. */
  id: string;
  section: IdeaSection;
  icon: Idea["icon"];
  title: string;
  body: string;
  why: string;
  does: Idea["does"];
  needs: StarterNeeds;
  /** What Let's do it puts in the composer: the request, ending where the person's own words go. Nothing is sent. */
  ask: string;
  /** The commands the work runs on, as `namespace action` (the tests find each in the command line). */
  uses: readonly string[];
  /** The Hub skill that carries the work, when there is one (the tests find it in the Hub's content). */
  skill?: string;
};

/** In the order of the pills, and in each pill what works at once before what needs a connection. */
const build = (): readonly Starter[] => [
  // money
  {
    id: "starter-savings-goal",
    section: "money",
    icon: "money",
    title: t`Name a savings goal and I'll work out the monthly number`,
    body: t`Tell me what it's for, how much and by when. I do the math, show two or three ways to get there, and check in with you each month.`,
    why: t`A goal with a number and a date is easier to keep than a wish, and the math is the part most people skip.`,
    does: [
      { name: t`A monthly target`, line: t`What to put aside each month, and what changes if you start later.` },
      { name: t`A check-in`, line: t`A reminder each month to see how it's going.` },
    ],
    needs: "nothing",
    ask: t`Can you work out how much I need to save each month, and remind me monthly to check in? I'm saving for `,
    uses: ["calc eval", "remind add"],
  },
  {
    id: "starter-bill-check",
    section: "money",
    icon: "money",
    title: t`Send me a bill and I'll tell you if it looks high`,
    body: t`A photo or the numbers from a phone, internet, power or insurance bill. I look up what others pay and what to say to lower yours.`,
    why: t`Most bills creep up without anyone noticing, and a short call usually brings them down.`,
    does: [
      { name: t`A fair price`, line: t`What people pay for the same plan where you are.` },
      { name: t`What to say`, line: t`The words to use when you call or chat with them.` },
    ],
    needs: "nothing",
    ask: t`Can you check whether one of my bills looks high and what to say to lower it? It's my `,
    uses: ["web search", "web read", "calc eval"],
  },
  {
    id: "starter-subscriptions",
    section: "money",
    icon: "markets",
    title: t`List what you pay for each month and I'll find what to cut`,
    body: t`Type it out or paste it. I add it up, show what each one costs a year, and remind you before the renewals you want to drop.`,
    why: t`Small monthly charges add up, and seeing them as a yearly number makes the choice easy.`,
    does: [
      { name: t`The yearly total`, line: t`Each subscription, and all of them, as a cost per year.` },
      { name: t`A reminder before each renewal`, line: t`For the ones you decide to drop.` },
    ],
    needs: "nothing",
    ask: t`Can you add up my subscriptions, tell me which ones to cut and remind me before each renewal? I pay for `,
    uses: ["calc eval", "remind add"],
  },
  {
    id: "starter-budget-page",
    section: "money",
    icon: "business",
    title: t`I can lay out a simple monthly budget on one page`,
    body: t`Tell me roughly what comes in and what goes out. I write the budget on one page with the numbers worked out.`,
    why: t`A budget you can read in one look is one you'll actually open again.`,
    does: [{ name: t`A one-page budget`, line: t`Income, bills and the rest, with what is left over.` }],
    needs: "nothing",
    ask: t`Can you make me a simple monthly budget on one page? I earn about `,
    uses: ["doc write", "calc eval"],
  },
  {
    id: "starter-loan-compare",
    section: "money",
    icon: "markets",
    title: t`Two ways to pay off a loan? I'll run both`,
    body: t`Give me the balance, the rate and what you can pay each month. I work out the time and interest for each way and tell you which wins.`,
    why: t`The difference between two ways to pay is often hundreds of dollars, and it takes one calculation to see.`,
    does: [{ name: t`Both ways, side by side`, line: t`How long each takes and how much interest each costs.` }],
    needs: "nothing",
    ask: t`Can you compare ways to pay off my loan? The balance is `,
    uses: ["calc eval"],
  },
  {
    id: "starter-find-renewals",
    section: "money",
    icon: "money",
    title: t`Connect your email and I'll find the renewals hiding in it`,
    body: t`Once it's connected I look through your receipts and notices for subscriptions, free trials and renewals, and list what you pay and when.`,
    why: t`Charges you forgot about show up in your inbox long before they show up in your head.`,
    does: [{ name: t`A list of what renews`, line: t`What it is, what it costs and the date, from your own mail.` }],
    needs: "email",
    ask: t`Can you look through my email for subscriptions and renewals and list what I pay and when?`,
    uses: ["mail search", "mail read"],
  },
  // time
  {
    id: "starter-remind",
    section: "time",
    icon: "work",
    title: t`Tell me what you keep putting off and when you'll do it`,
    body: t`I put it on your reminders for the time you pick and nudge you then. Say it's every week and I'll repeat it.`,
    why: t`A thing with a time on it gets done more often than a thing you mean to do.`,
    does: [{ name: t`A reminder`, line: t`At the time you pick, once or every day, weekday or week.` }],
    needs: "nothing",
    ask: t`Can you remind me to `,
    uses: ["remind add"],
    skill: "remind-me",
  },
  {
    id: "starter-weather-morning",
    section: "time",
    icon: "weather",
    title: t`I can tell you each morning what to wear for the weather`,
    body: t`Tell me your city and the time. Each morning I check the forecast and send one line: coat or no coat, rain or sun.`,
    why: t`It takes me a second to check and it saves you the guess, every day.`,
    does: [{ name: t`A morning weather line`, line: t`At the time you pick. You approve the routine once and I do the rest.` }],
    needs: "nothing",
    ask: t`Can you set up a routine that tells me each morning what the weather will be like and what to wear? I'm in `,
    uses: ["weather forecast", "schedule create"],
  },
  {
    id: "starter-mind-dump",
    section: "time",
    icon: "mind",
    title: t`Tell me everything on your mind and I'll turn it into a plan`,
    body: t`Type it out messy, or say it. I sort what matters, put the items on your Tasks list and ask which ones you want a reminder for.`,
    why: t`Getting it all out of your head is the hard part, and sorting it is something I can do in a minute.`,
    does: [
      { name: t`A sorted list`, line: t`What matters first, what can wait, what to drop.` },
      { name: t`Tasks and reminders`, line: t`Each item on your list, with a reminder where you want one.` },
    ],
    needs: "nothing",
    ask: t`Here's everything on my mind. Can you turn it into a plan, with reminders where it matters? `,
    uses: ["todo add", "remind add"],
  },
  {
    id: "starter-screenshot-dates",
    section: "time",
    icon: "work",
    title: t`Send me a screenshot and I'll pull out the dates and to-dos`,
    body: t`A flyer, a school message, a schedule or a group chat. I read it, list what's due and when, and add each one to your Tasks.`,
    why: t`Dates buried in a picture are easy to miss, and I can read them for you.`,
    does: [{ name: t`Dates and to-dos on your list`, line: t`What it is and when it's due, with a reminder if you ask.` }],
    needs: "nothing",
    ask: t`I'll send a screenshot. Can you pull out the dates and to-dos and add them to my list with a reminder for each date?`,
    uses: ["todo add", "remind add"],
  },
  {
    id: "starter-plan-trip",
    section: "time",
    icon: "travel",
    title: t`Tell me where and when and I'll plan the trip day by day`,
    body: t`I read up on the place, then write each day with travel times, where to stay and what to book first. You do the booking.`,
    why: t`A plan with the times worked out turns a pile of tabs into a trip.`,
    does: [
      { name: t`A day-by-day plan`, line: t`With how to get around.` },
      { name: t`What to book first`, line: t`In order of what sells out.` },
    ],
    needs: "nothing",
    ask: t`Can you plan a trip for me? I want to go to `,
    uses: ["web search", "web read", "doc write"],
  },
  {
    id: "starter-packing",
    section: "time",
    icon: "travel",
    title: t`I can write your packing list from the forecast`,
    body: t`Tell me where, for how long and what you'll do. I check the weather for those days and write a list that fits it, easy-to-forget things too.`,
    why: t`A list made from the actual forecast beats packing for every kind of weather.`,
    does: [{ name: t`A packing list`, line: t`Matched to the weather and your plans, ready to tick off.` }],
    needs: "nothing",
    ask: t`Can you make me a packing list? I'm going to `,
    uses: ["weather forecast"],
    skill: "pack-for-a-trip",
  },
  {
    id: "starter-weekend-events",
    section: "time",
    icon: "culture",
    title: t`Free this weekend? I'll find something worth going to`,
    body: t`Tell me your area and what you like. I search events and shows, check the dates, and give you three picks with the links.`,
    why: t`Finding something good takes a lot of searching, and I can do that part for you.`,
    does: [{ name: t`Three picks`, line: t`What, where, when and the link, so you can choose.` }],
    needs: "nothing",
    ask: t`Can you find me something to do this weekend? I'm in `,
    uses: ["web search", "web read"],
  },
  {
    id: "starter-watch-page",
    section: "time",
    icon: "spark",
    title: t`Name something to keep an eye on and I'll tell you when it changes`,
    body: t`A page, a release date, a ticket sale, a result. I check it on a schedule you pick and message you when it changes. You approve it once.`,
    why: t`Checking the same page over and over is the kind of job I can take off you.`,
    does: [{ name: t`A message when it changes`, line: t`What changed, and the link. Nothing when it hasn't.` }],
    needs: "nothing",
    ask: t`Can you keep an eye on something and tell me when it changes? It's `,
    uses: ["web read", "schedule create"],
  },
  {
    id: "starter-draft-replies",
    section: "time",
    icon: "work",
    title: t`Connect your email and I'll draft the replies you owe`,
    body: t`I find the messages you haven't answered and write a short reply in your voice for each, as drafts. Nothing is sent without your yes.`,
    why: t`The reply you owe is often a minute of writing and a week of putting off.`,
    does: [{ name: t`Drafts, ready to read`, line: t`One short reply for each message waiting on you.` }],
    needs: "email",
    ask: t`Can you look for the emails I haven't answered and draft a reply to each?`,
    uses: ["mail search", "mail read", "mail draft"],
    skill: "reply-for-me",
  },
  {
    id: "starter-calendar-week",
    section: "time",
    icon: "work",
    title: t`Connect your calendar and I'll tell you what your week holds`,
    body: t`Once it's connected I read every calendar together, point out clashes and free evenings, and say what needs prep.`,
    why: t`Your week is in your calendar already, and I can read it faster than you can scroll it.`,
    does: [{ name: t`Your week in a few lines`, line: t`Clashes, free time and what to get ready for.` }],
    needs: "calendar",
    ask: t`Can you look at my calendar and tell me what my week looks like, with any clashes?`,
    uses: ["calendar list", "calendar read"],
  },
  // shopping
  {
    id: "starter-research-purchase",
    section: "shopping",
    icon: "business",
    title: t`Tell me what you want to buy and I'll find the one worth it`,
    body: t`I read the reviews and tests, skip the sponsored picks, and give you a short list with one clear winner and why, at your budget.`,
    why: t`Good advice on what to buy is buried under ads, and I can dig it out.`,
    does: [{ name: t`A short list and a pick`, line: t`Three or four options, the one I'd buy, and why.` }],
    needs: "nothing",
    ask: t`Can you research what to buy? I'm looking for `,
    uses: ["web search", "web read"],
  },
  {
    id: "starter-photo-find",
    section: "shopping",
    icon: "fashion",
    title: t`Send a photo of something you like and I'll find ones like it`,
    body: t`A shirt, a lamp, a pair of shoes. I look for close matches, and the same one if it is out there, with prices from a few shops and the links.`,
    why: t`You already know what you like, and a photo is the fastest way to say it.`,
    does: [{ name: t`Close matches, or the same one`, line: t`Prices from a few shops, cheapest first, with links.` }],
    needs: "nothing",
    ask: t`I'll send a photo. Can you find this or something close for less?`,
    uses: ["web search", "web read"],
  },
  {
    id: "starter-gift",
    section: "shopping",
    icon: "family",
    title: t`Shopping for a gift? Tell me who it's for`,
    body: t`Their age, what they like, your budget. I give you five ideas with links and tell you which one I'd buy.`,
    why: t`A gift is easier to pick when someone has done the searching, and I can do that.`,
    does: [{ name: t`Five ideas and a pick`, line: t`Each with a link and a line on why it fits them.` }],
    needs: "nothing",
    ask: t`Can you help me find a gift? It's for `,
    uses: ["web search", "web read"],
  },
  {
    id: "starter-meal-plan",
    section: "shopping",
    icon: "food",
    title: t`I can plan the week's dinners and the shopping list to match`,
    body: t`Tell me how many you cook for, what you like and what to avoid. I write seven dinners and a list by aisle, and put it on your Tasks.`,
    why: t`Deciding what's for dinner every night is a chore, and I can do it once for the week.`,
    does: [
      { name: t`Seven dinners`, line: t`With the steps.` },
      { name: t`A shopping list`, line: t`Grouped by aisle, on your Tasks.` },
    ],
    needs: "nothing",
    ask: t`Can you plan my dinners for the week and make a shopping list? I cook for `,
    uses: ["doc write", "todo add"],
  },
  {
    id: "starter-compare-two",
    section: "shopping",
    icon: "tech",
    title: t`Stuck between two things? I'll compare them on one page`,
    body: t`Name the two. I read the specs and reviews and lay out a side-by-side page with what matters for you, and a pick.`,
    why: t`A side-by-side page makes the choice quicker than reading twenty tabs.`,
    does: [{ name: t`A comparison page`, line: t`Side by side, with a pick.` }],
    needs: "nothing",
    ask: t`Can you compare two things for me on a page? They are `,
    uses: ["web search", "web read", "doc write"],
  },
  // people
  {
    id: "starter-trivia",
    section: "people",
    icon: "games",
    title: t`Gather the group. I'll write you a trivia night`,
    body: t`Tell me who's playing and what they know. I write four rounds with an answer sheet, as a page you can put up on the TV.`,
    why: t`A trivia night is a good evening, and writing the questions is the work I can take.`,
    does: [{ name: t`Four rounds and the answers`, line: t`Pitched to your group, as a page you can open anywhere.` }],
    needs: "nothing",
    ask: t`Can you write a trivia night for my group? It's `,
    uses: ["doc write"],
  },
  {
    id: "starter-hard-words",
    section: "people",
    icon: "mind",
    title: t`Need to say something hard? I'll help you find the words`,
    body: t`Tell me what happened and who it's for. I write two or three ways to say it, from gentle to direct. You choose, and you send it.`,
    why: t`The right words are hard to find when it matters, and a few drafts to react to make it easier.`,
    does: [{ name: t`Two or three versions`, line: t`Gentle to direct, in your voice, for you to pick from.` }],
    needs: "nothing",
    ask: t`I need to tell someone something hard. Can you help me find the words? `,
    uses: [],
  },
  {
    id: "starter-birthdays",
    section: "people",
    icon: "family",
    title: t`Tell me the birthdays that matter and I won't let one slip`,
    body: t`Give me names and dates. I set a reminder a week ahead for each, with a gift idea or a message ready, and keep the dates in your notes.`,
    why: t`People remember when you remember, and a reminder a week ahead is enough time to do it well.`,
    does: [
      { name: t`A reminder a week ahead`, line: t`For each birthday you give me.` },
      { name: t`The dates, kept`, line: t`In a note for each person.` },
    ],
    needs: "nothing",
    ask: t`Can you remember these birthdays and remind me a week before each? `,
    uses: ["remind add", "note add"],
  },
  {
    id: "starter-toast-note",
    section: "people",
    icon: "culture",
    title: t`I'll write the toast, the card or the thank-you note`,
    body: t`Tell me the occasion, who it's for and two things you love about them. I write it to sound like you, and you change what you want.`,
    why: t`It's easier to fix a draft than to face a blank page.`,
    does: [{ name: t`A draft in your voice`, line: t`Short, warm and specific, for you to change.` }],
    needs: "nothing",
    ask: t`Can you write something for an occasion? It's `,
    uses: [],
  },
  {
    id: "starter-party-plan",
    section: "people",
    icon: "home",
    title: t`Planning a dinner or a party? I'll do the plan and the countdown`,
    body: t`Headcount, budget, any allergies. I set the menu and the shopping list, write the invite for you to send, and count down the days.`,
    why: t`A party is mostly a list of small jobs in the right order, and I can make that list.`,
    does: [
      { name: t`A menu and a shopping list`, line: t`For your headcount and budget, with allergies in mind.` },
      { name: t`An invite to send`, line: t`Written for you. You send it.` },
    ],
    needs: "nothing",
    ask: t`Can you plan a party for me? It's for `,
    uses: ["doc write", "todo add", "remind add"],
  },
  {
    id: "starter-remember-person",
    section: "people",
    icon: "family",
    title: t`Tell me about someone you want to remember`,
    body: t`What they like, what's going on in their life, what you last talked about. I keep it in a note on them and remind you to reach out.`,
    why: t`It's the small things people tell you that make them feel remembered, and I won't forget them.`,
    does: [{ name: t`A note for them`, line: t`What you told me, for you to read, fix or remove.` }],
    needs: "nothing",
    ask: t`There's someone I want to keep track of. Their name is `,
    uses: ["note add", "remind add"],
  },
  // health
  {
    id: "starter-workouts",
    section: "health",
    icon: "fitness",
    title: t`Tell me your goal and I'll build your week of workouts`,
    body: t`How many days, what you have at home and what you want. I write the week, start easy, and put your workout days on your reminders.`,
    why: t`A plan that fits your week is easier to start than a plan from a magazine.`,
    does: [
      { name: t`A week of workouts`, line: t`For your goal and what you have.` },
      { name: t`Reminders on your days`, line: t`At the time you pick.` },
    ],
    needs: "nothing",
    ask: t`Can you build me a workout plan and remind me on my workout days? My goal is `,
    uses: ["doc write", "remind add"],
  },
  {
    id: "starter-start-habit",
    section: "health",
    icon: "mind",
    title: t`Name a habit you want to start and I'll nudge you`,
    body: t`Tell me the habit and the time of day you'd really do it. I send a nudge then, every day, weekday or week as you say.`,
    why: t`A habit sticks when it has a time and someone who asks.`,
    does: [{ name: t`A nudge at your time`, line: t`Every day, weekday or week, as you say.` }],
    needs: "nothing",
    ask: t`Can you help me start a habit and nudge me? I want to `,
    uses: ["remind add"],
  },
  {
    id: "starter-break-habit",
    section: "health",
    icon: "mind",
    title: t`Name a habit you want to break and I'll nudge you before it hits`,
    body: t`Tell me when it usually happens. I write a small plan and nudge you at those times, not after.`,
    why: t`The nudge only helps if it comes before the moment, and I can time it for you.`,
    does: [
      { name: t`A small plan`, line: t`What sets it off, and what to do instead.` },
      { name: t`Nudges at your slip times`, line: t`Before, not after.` },
    ],
    needs: "nothing",
    ask: t`Can you help me break a habit and nudge me before it hits? It usually happens `,
    uses: ["remind add"],
  },
  {
    id: "starter-fridge-dinner",
    section: "health",
    icon: "food",
    title: t`Tell me what's in the fridge and I'll tell you what to cook`,
    body: t`Type it or send a photo. I give you three dinners that use it up, with the steps and what you may need to grab.`,
    why: t`What you already have is usually enough, and I'm quick at finding the meal in it.`,
    does: [{ name: t`Three dinners`, line: t`With the steps, and what's missing, if anything.` }],
    needs: "nothing",
    ask: t`Here's what's in my fridge. Can you tell me what to cook? `,
    uses: [],
  },
  {
    id: "starter-meal-photo",
    section: "health",
    icon: "food",
    title: t`Snap your meal and I'll estimate what's in it`,
    body: t`Send a photo or type a sentence. I estimate the calories and ingredients and keep the day's total in a note. If it's unclear, I ask.`,
    why: t`Logging is the part people give up on, and a photo makes it one step.`,
    does: [{ name: t`Calories and ingredients`, line: t`An estimate for each meal, and a running total for the day.` }],
    needs: "nothing",
    ask: t`I'll send a photo of my meal. Can you estimate the calories and keep today's total?`,
    uses: ["note add"],
  },
  {
    id: "starter-doctor-prep",
    section: "health",
    icon: "health",
    title: t`Seeing a doctor soon? I'll help you get ready`,
    body: t`Tell me what's going on. I write the questions to ask, what to bring and what to note down, so the visit isn't a blur. I don't diagnose.`,
    why: t`Appointments are short, and a list made beforehand gets you more out of them.`,
    does: [{ name: t`Questions and things to bring`, line: t`One page to read in the waiting room.` }],
    needs: "nothing",
    ask: t`Can you help me get ready for a doctor visit? It's about `,
    uses: [],
  },
  // projects
  {
    id: "starter-study-plan",
    section: "projects",
    icon: "education",
    title: t`Want to learn something? I'll make you a plan by the week`,
    body: t`Tell me what and how much time you have. I write each week with what to read, watch and practice, and quiz you when you ask.`,
    why: t`Learning goes faster with a plan that fits your time, and writing one is quick for me.`,
    does: [
      { name: t`A plan by the week`, line: t`What to read, watch and practice.` },
      { name: t`Reminders to study`, line: t`On the days you choose.` },
    ],
    needs: "nothing",
    ask: t`Can you make me a study plan and remind me on my study days? I want to learn `,
    uses: ["doc write", "remind add"],
  },
  {
    id: "starter-first-draft",
    section: "projects",
    icon: "work",
    title: t`Tell me what you've been avoiding writing and I'll draft it`,
    body: t`A cover letter, a tricky email, a post. Give me the facts. I write a first draft in your voice, and we sharpen it together.`,
    why: t`The first draft is the hard part, and it takes me a minute.`,
    does: [{ name: t`A first draft`, line: t`In your voice, for you to change until it's right.` }],
    needs: "nothing",
    ask: t`Can you write a first draft of `,
    uses: [],
  },
  {
    id: "starter-resume",
    section: "projects",
    icon: "career",
    title: t`Paste your resume and a job link and I'll tailor it`,
    body: t`I rewrite it for the role, point out the gaps and write the cover note. You see every change before you use it.`,
    why: t`A resume made for the job gets read, and tailoring one is slow by hand.`,
    does: [
      { name: t`A resume for the role`, line: t`Your own words, shaped to the job.` },
      { name: t`A cover note`, line: t`Short, in your voice.` },
    ],
    needs: "nothing",
    ask: t`Can you tailor my resume to a job? I'll paste both. `,
    uses: ["web read"],
  },
  {
    id: "starter-make-image",
    section: "projects",
    icon: "art",
    title: t`I can make an image from your words`,
    body: t`Describe a poster, a card, a profile picture or a scene, or send a photo to change. I make a few to pick from and keep them for you.`,
    why: t`It's a quick way to see what I make, and you can ask again until it's right.`,
    does: [{ name: t`A few pictures to pick from`, line: t`Kept for you. Each one uses a few Sparks.` }],
    needs: "nothing",
    ask: t`Can you make me an image of `,
    uses: ["image make"],
    skill: "create-an-image",
  },
  {
    id: "starter-moving",
    section: "projects",
    icon: "home",
    title: t`Moving? I'll write the checklist and the dated timeline`,
    body: t`Tell me the date and where. I list the address changes, utilities, packing by room and who to tell, with the dates on your Tasks.`,
    why: t`A move is a hundred small jobs, and most of the stress is not knowing what's next.`,
    does: [
      { name: t`A dated checklist`, line: t`Address changes, utilities, packing and who to tell.` },
      { name: t`Dates on your Tasks`, line: t`So nothing slips the week of.` },
    ],
    needs: "nothing",
    ask: t`Can you make a moving checklist and timeline? I move on `,
    uses: ["doc write", "todo add"],
  },
  {
    id: "starter-broken-thing",
    section: "projects",
    icon: "home",
    title: t`Snap what's broken and I'll tell you what to look for`,
    body: t`I work out what it is, which part or fix you need, and walk you through the repair, including the step the manual skips.`,
    why: t`Most repairs are one part and ten minutes once you know which part.`,
    does: [{ name: t`The part and the steps`, line: t`What to look for, where to find it, and how to fit it.` }],
    needs: "nothing",
    ask: t`I'll send a photo of something broken. Can you tell me what part I need and how to fix it?`,
    uses: ["web search", "web read"],
  },
  {
    id: "starter-about-me",
    section: "projects",
    icon: "mind",
    title: t`Tell me about yourself and I'll start a page about you`,
    body: t`Where you live, what you do, what you love, what you can't stand. I keep it as facts you can read, fix or remove, and use it everywhere.`,
    why: t`The more I know, the less I have to ask, and you can read all of it.`,
    does: [{ name: t`Facts about you, kept`, line: t`On your page, where you can correct or forget any of them.` }],
    needs: "nothing",
    ask: t`Let me tell you about myself so you can remember it. `,
    uses: ["note add"],
  },
];

let built: { locale: string; list: readonly Starter[] } | undefined;

/** Every starter, in the words of the language showing now (built once per language: the words are read when a screen draws, never at import). */
export function allStarters(): readonly Starter[] {
  if (built === undefined || built.locale !== i18n.locale) built = { locale: i18n.locale, list: build() };
  return built.list;
}

/** The first line of a starter's sheet under "Why I suggested this": that it is a place to begin, and what it needs. */
export const needsLine = (needs: StarterNeeds): string =>
  needs === "email"
    ? t`Getting started. Connect your email first, so I can read it. I send nothing without your yes.`
    : needs === "calendar"
      ? t`Getting started. Connect your calendar first, so I can read it.`
      : t`Getting started. Needs nothing connected.`;

/** A starter's id, so the list can tell it from an idea your Sylo wrote. */
export const isStarterId = (id: string): boolean => id.startsWith("starter-");

/** What a starter needs connected first, if it is one. */
export const starterNeeds = (id: string): StarterNeeds | undefined => allStarters().find((s) => s.id === id)?.needs;

/** The request Let's do it puts in the composer for a starter. */
export const starterAsk = (id: string): string | undefined => allStarters().find((s) => s.id === id)?.ask;

/** Own ideas at which the starters stop: from `STARTERS_FEW_AT` own ideas a short set stays, at `STARTERS_END_AT` none. */
export const STARTERS_FEW_AT = 3;
export const STARTERS_END_AT = 6;
/** How many starters stay while the person has `STARTERS_FEW_AT` to `STARTERS_END_AT - 1` ideas of their own. */
export const STARTERS_FEW = 5;

/**
 * The ones a new person meets first, one from each section: they work at once, need nothing, and show what a first answer looks like. A person with no
 * ideas of their own sees these at the top, ahead of the getting-started ideas your Sylo writes; the rest follow.
 */
export const STARTER_LEAD: readonly string[] = [
  "starter-bill-check",
  "starter-weekend-events",
  "starter-research-purchase",
  "starter-trivia",
  "starter-fridge-dinner",
  "starter-make-image",
];

/** One from each section in turn, so a short set is not all one pill's. */
function acrossSections(list: readonly Starter[]): readonly Starter[] {
  const by = new Map<IdeaSection, Starter[]>();
  for (const s of list) by.set(s.section, [...(by.get(s.section) ?? []), s]);
  const rows = [...by.values()];
  const out: Starter[] = [];
  for (let i = 0; rows.some((r) => i < r.length); i += 1) {
    for (const r of rows) {
      const s = r[i];
      if (s !== undefined) out.push(s);
    }
  }
  return out;
}

/**
 * The starters to show, given how many ideas of the person's own are on the list (those your Sylo wrote from what it knows of them, not the getting-started
 * ones) and the ones they have taken up or turned down. All of them for a person with fewer than three; five from three (one from each section in turn); none from six, so the list
 * becomes theirs. The same rule the edge keeps for its own getting-started ideas.
 */
export function startersFor(own: number, gone: readonly string[]): readonly Starter[] {
  if (own >= STARTERS_END_AT) return [];
  const left = allStarters().filter((s) => !gone.includes(s.id));
  return own >= STARTERS_FEW_AT ? acrossSections(left).slice(0, STARTERS_FEW) : left;
}

/** A starter as the list draws it. */
export function starterIdea(starter: Starter, at: number): Idea {
  return {
    id: starter.id,
    section: starter.section,
    icon: starter.icon,
    title: starter.title,
    body: starter.body,
    origin: "start",
    at,
    why: starter.why,
    basis: [needsLine(starter.needs)],
    does: starter.does,
  };
}

/**
 * The list the tab draws: the ideas your Sylo wrote, then the starters that are due. Starters stand only under a list that is read (a list still loading, offline
 * or refused shows what it shows, and neither does one only kept from an earlier launch: `read` says the list itself was told), and a list with none of the person's own, or none at all, is `new`, so the note that ideas sharpen as I learn about them shows.
 */
export function listWithStarters(
  phase: IdeasPhase,
  ideas: readonly Idea[],
  done: { readonly gone: readonly string[]; readonly liked: readonly string[]; readonly read: boolean; readonly canOffer: (needs: StarterNeeds) => boolean },
): { phase: IdeasPhase; ideas: readonly Idea[] } {
  if (!done.read || (phase !== "new" && phase !== "empty" && phase !== "ready")) return { phase, ideas };
  const own = ideas.filter((idea) => idea.origin !== "start").length;
  // a starter that needs a connection the person has, or cannot make yet, is not on the list; it comes back by itself if the account goes
  const away = allStarters()
    .filter((s) => !done.canOffer(s.needs))
    .map((s) => s.id);
  const starters = startersFor(own, [...done.gone, ...away]).map((starter) => {
    const idea = starterIdea(starter, 0);
    return done.liked.includes(starter.id) ? { ...idea, rating: "up" as const } : idea;
  });
  // nothing of their own yet: the lead starters first, then what your Sylo wrote to begin, then the rest, so the first screen is the long list
  const lead = own === 0 ? STARTER_LEAD.flatMap((id) => starters.filter((s) => s.id === id)) : [];
  const rest = starters.filter((s) => !lead.includes(s));
  const all = [...lead, ...ideas, ...rest];
  return { phase: own === 0 && all.length > 0 ? "new" : phase, ideas: all };
}
