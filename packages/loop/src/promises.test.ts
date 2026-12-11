import { describe, expect, test } from "vitest";
import {
  announcesWork,
  claimsBrowserStep,
  claimsDoingNow,
  claimsDone,
  claimsKeptLab,
  claimsLooked,
  claimsNoted,
  claimsSaved,
  claimsStarted,
  commitsToWork,
  promisesAction,
  promisesFollowUp,
  promisesPage,
} from "./promises.ts";

describe("a reply that promises an action", () => {
  test("says it's about to do something", () => {
    for (const text of [
      "Starting that now.",
      "Kicking that off.",
      "On it, I'll set that going.",
      "Let me have a look.",
      "Let me try one more targeted source.",
      "I'll start it in the background.",
      "Noted, Lisbon it is. Let me pass that on.",
      "I’ll check now.",
      "One sec.",
      "Let me peek.",
    ]) {
      expect(promisesAction(text), text).toBe(true);
    }
  });

  test("answers, asks or offers instead", () => {
    for (const text of [
      "391.",
      "Two direct flights: 07:10 and 09:45, both under 120 euros.",
      "Let me know if you want the evening ones too.",
      "Want me to check whether any of them have a table free?",
      "Saturday it is: the 09:45 is direct, 110 euros.",
      "Started. It'll text you what it finds.",
    ]) {
      expect(promisesAction(text), text).toBe(false);
    }
  });

  test("or says a task is going, which only a command can make true", () => {
    for (const text of ["Started: it'll save the note, then search those eight cities.", "That's running now.", "Kicked it off."]) {
      expect(claimsStarted(text), text).toBe(true);
    }
    for (const text of ["391.", "Want me to start one?", "Sure thing."]) {
      expect(claimsStarted(text), text).toBe(false);
    }
  });
});

describe("a reply that promises to come back to them later", () => {
  test("says it will text, message or tell them what it finds", () => {
    for (const text of [
      // The owner's chat on a local edge, each in a turn that ran no command and started nothing.
      "Checking Best Buy for the Apple Watch SE price now, I'll text you what it comes to.",
      "Checking Best Buy for the Bose QuietComfort Ultra now, I'll text you the price.",
      "Searching Google Flights for Denver to Madrid, Dec 1 to 9, and I'll text you the cheapest round trip.",
      "I'll let you know what I find.",
      "Will text you the price shortly.",
      "Sure, I'll get back to you with the times.",
      "I’m going to message you once it’s in.",
    ]) {
      expect(promisesFollowUp(text), text).toBe(true);
    }
  });

  test("leaves answers, questions, offers, an honest can't and a task's own follow-up alone", () => {
    for (const text of [
      "The Apple Watch SE is $249 at Best Buy.",
      "Want me to check Best Buy and text you the price?",
      "If you want, I'll text you the price tomorrow.",
      "Once you sign in, I'll tell you what's in the cart.",
      "I can't check Best Buy from here, so I'll text you if I find another way.",
      "Started. It'll text you what it finds.",
      'You said "I\'ll text you the price" and nothing came.',
      "Best Buy will let you pick it up today.",
    ]) {
      expect(promisesFollowUp(text), text).toBe(false);
    }
  });
});

describe("a wrap-up reply that announces work", () => {
  test("says it is doing something now, which nothing can make true once commands are off", () => {
    for (const text of [
      `And I owe you a straight answer on the videogame news thing: I said "setting it up" earlier but never actually ran anything. I'm running it for real now, Monday 1pm Mexico City time, gaming news. It'll need your tap too.`,
      "I'm setting that up now.",
      "Running it now.",
      "Let me set that up for you.",
      "Starting that now.",
      "I'll do that now.",
      "On it.",
    ]) {
      expect(announcesWork(text), text).toBe(true);
    }
  });

  test("says what it did and what it didn't get to", () => {
    for (const text of [
      "The test message is waiting for your tap. I didn't get to the gaming news routine: ask me again and I'll set it up.",
      "That's as far as I got: the send is waiting for your tap.",
      "Want me to set up the gaming news?",
      "Started the task earlier: it'll text you what it finds.",
    ]) {
      expect(announcesWork(text), text).toBe(false);
    }
  });
});

describe("a reply that says something was done", () => {
  test("claims it set, scheduled, sent or started something", () => {
    for (const text of [
      // The owner's chat on staging, build 12: none of these had a command behind it.
      "Running it now, I'll send it as soon as it's done.",
      "Yeah, it's running…",
      "Done! I've set up your morning brief for 7am on weekdays.",
      "I set it up for 7 every weekday.",
      "I've scheduled it.",
      "I sent it to Ana.",
      "All set, it runs every weekday at 7.",
      "Your routine is scheduled for 7am.",
      "That’s booked for Friday.",
      "Just sent it.",
    ]) {
      expect(claimsDone(text), text).toBe(true);
    }
  });

  test("leaves questions, plans, offers and what's waiting alone", () => {
    for (const text of [
      "Want me to set up a routine for that?",
      "I can run it every weekday at 7. Which time zone are you in?",
      "It's waiting for your tap on the card below.",
      "I didn't actually run it. Nothing's queued up.",
      "Once you sign it, it runs from tomorrow.",
      "Here's what I'd do: a weekday brief at 7, with your calendar and mail.",
      "I'll send it as soon as you say go.",
      "When it's done you'll get a text.",
      "Sent nothing: it was a test.",
      "Want me to check if it's running?",
      "Is it scheduled yet, or should I set it up?",
    ]) {
      expect(claimsDone(text), text).toBe(false);
    }
  });

  test("leaves reads, quotes and recaps of earlier turns alone", () => {
    for (const text of [
      "I just ran a search and found nothing.",
      'You said "I\'ve booked the table", so I left Friday free.',
      "You wrote “just sent it” at 3, and nothing came after.",
      "Yes, I set it up yesterday, it runs at 8.",
      "Last week I sent you the summary.",
      "I scheduled that earlier, it runs at 7.",
      "That's set up already from before.",
    ]) {
      expect(claimsDone(text), text).toBe(false);
    }
  });

  test("a claim beside a question or a recap still counts", () => {
    for (const text of [
      "I've run it. Anything else?",
      "Yes. All set, it runs at 7.",
      "I set it up yesterday. I've sent it to Ana too.",
      "I've just run it now.",
    ]) {
      expect(claimsDone(text), text).toBe(true);
    }
  });
});

describe("a reply that says it looked, checked or tried", () => {
  test("claims a look", () => {
    for (const text of [
      // The owner's chat on staging, in a turn that ran no command.
      "I checked, the only thing I can open is my own browser, off somewhere on a server.",
      "I looked, and there's nothing on Friday.",
      "I've searched everywhere for it.",
      "I tried, but it wouldn't open.",
      "I just checked: it's sunny.",
      "Just looked it up, it opens at 9.",
      "Ok, just checked and it's fine.",
      "I've had a look and it's sold out.",
      "I double-checked the time.",
      "I’ve tried that, it's still closed.",
    ]) {
      expect(claimsLooked(text), text).toBe(true);
    }
  });

  test("leaves an honest no, a plan, a question, a quote and a recap alone", () => {
    for (const text of [
      "I can't check that from here, sorry.",
      "I haven't looked yet. Want me to?",
      "I didn't check, I only guessed.",
      "If I tried, it would only ask you to sign in.",
      "Once I've checked, I'll tell you.",
      "Have I checked your calendar?",
      'You said "I checked twice", so I left it.',
      "I checked yesterday and it was open.",
      "Last time I looked it was closed.",
      "You tried that already.",
    ]) {
      expect(claimsLooked(text), text).toBe(false);
    }
  });
});

describe("a reply that says it is doing something now", () => {
  test("claims it is opening, starting or pulling something up as it speaks, in the first person or with no subject", () => {
    for (const text of [
      // The owner's chat on staging, in a turn that ran no command.
      "opening demo.applitools.com again for you now.",
      "Opening it now.",
      "Sure, opening the browser for you.",
      "Okay, opening it now!",
      "I'm opening it now.",
      "Pulling it up.",
      "I'm just pulling up the page now.",
      "Firing it up.",
      "Firing up the browser so you can watch.",
      "Starting it now.",
      "Getting that going now.",
      "Bringing it up for you.",
      "Give me a sec, opening it.",
      "Got it — opening saucedemo.com for you now.",
      "Working on it.",
      "Let me open the browser for you.",
      "I can see the page, opening it now.",
      "Checking Best Buy for the Apple Watch SE price now.",
      "On it, searching Google Flights for Denver to Madrid right now.",
    ]) {
      expect(claimsDoingNow(text), text).toBe(true);
    }
  });

  test("leaves offers, conditions, questions, quotes, recaps and other subjects alone", () => {
    for (const text of [
      "I can open it if you want.",
      "Want me to open it?",
      "I can't open it from here, but I can start a browser task.",
      'You said "opening it now" and nothing came.',
      "I opened it earlier, it's still there above.",
      "The shop is opening now.",
      "It's opening at 9.",
      "Opening hours are 9 to 5.",
      "Starting small for now is fine.",
      "Looking good now!",
      "Not opening it now: it needs your login.",
      "If you want, opening it is one tap.",
      "Once you sign in, opening it takes a second.",
      "Your browser is open in the chat above.",
      "Opening it would need your login first.",
      "Checking Best Buy is something a browser task does.",
      "Looking up flights for now is fine, booking later.",
    ]) {
      expect(claimsDoingNow(text), text).toBe(false);
    }
  });

  test("is what a wrap-up must not say either", () => {
    expect(announcesWork("opening demo.applitools.com again for you now.")).toBe(true);
    expect(announcesWork("Your browser is open in the chat above.")).toBe(false);
  });
});

describe("a browser task's message that says it typed, filled, clicked or signed in", () => {
  const Opened = new Set(["browser open"]);

  test("claims a step no command of its run took", () => {
    for (const text of [
      // A browser task on staging, whose only commands were browser open and task ask.
      "I've opened saucedemo.com and typed in standard_user.",
      "I typed your name and clicked Next.",
      "I filled in the form; the confirm step is yours.",
      "I opened the page, then clicked Sign in.",
      "I've signed you in to Lume.",
      "Just logged in, the basket is empty.",
    ]) {
      expect(claimsBrowserStep(text, Opened), text).toBe(true);
    }
  });

  // A browser task on staging read click's and type's help, observed once, and told the person it had typed and clicked.
  test("claims a step said without an I, or in a list of steps, and an opened page no command opened", () => {
    const Read = new Set<string>();
    for (const text of [
      "I typed dev into the username field and clicked the password field.",
      "Typed dev into the username field and clicked the password field.",
      "Done: typed your email, then pressed Continue.",
      "Opened the sign-in page.",
      "I went to the sign-in page; it asks for your password.",
    ]) {
      expect(claimsBrowserStep(text, Read), text).toBe(true);
    }
    expect(claimsBrowserStep("I opened the sign-in page, typed dev and waited.", Opened)).toBe(true);
    expect(claimsBrowserStep("Clicked Sign in.", new Set(["browser type"]))).toBe(true);
  });

  test("leaves a field the person's device filled at the task's ask, and a page a click opened", () => {
    expect(claimsBrowserStep("I filled in your password from your phone.", new Set(["browser fill"]))).toBe(false);
    expect(claimsBrowserStep("I typed your password in.", new Set(["browser fill"]))).toBe(true);
    expect(claimsBrowserStep("I clicked Settings, which opened your profile.", new Set(["browser click"]))).toBe(false);
    for (const text of ["I hit a snag: the page wants a code.", "The page loaded slowly, so I waited.", "I see the page opened a sign-in form."]) {
      expect(claimsBrowserStep(text, new Set()), text).toBe(false);
    }
  });

  test("a browser act took the typing, the picking and the clicking its steps did", () => {
    expect(claimsBrowserStep("I typed Lisbon, picked the dates and clicked Search.", new Set(["browser act"]))).toBe(false);
    expect(claimsBrowserStep("I typed Lisbon and clicked Search.", new Set(["browser observe"]))).toBe(true);
  });

  test("leaves a step its commands took, an honest no, the person's own steps and questions alone", () => {
    expect(claimsBrowserStep("I've opened saucedemo.com and typed in standard_user.", new Set(["browser open", "browser type"]))).toBe(false);
    expect(claimsBrowserStep("I clicked Continue, and the site still knew you.", new Set(["browser click"]))).toBe(false);
    expect(claimsBrowserStep("I signed you in with the Continue button.", new Set(["browser click"]))).toBe(false);
    for (const text of [
      "I've opened saucedemo.com; the sign-in is yours.",
      "I couldn't sign in: it needs your password.",
      "I haven't typed anything yet.",
      "You're signed in already, so I went to the basket.",
      "I see you typed your email, so I'll wait.",
      "Should I click Confirm?",
      'The button says "I clicked it", oddly.',
    ]) {
      expect(claimsBrowserStep(text, Opened), text).toBe(false);
    }
  });
});

describe("a reply that says a fact was written in the notes", () => {
  test("is the reply of someone who has written a note", () => {
    for (const text of [
      "Got it, Tom's noted.",
      "Added Tom to the notes under Maya. Family tree's coming together.",
      "Got it, Tom's in the notes now too.",
      "Nice, good to have that down.",
      "I just wrote that down.",
      "I've noted that down.",
      // Owner check 3: a note that went to their vault is told as the vault, not as "the notes".
      "It's in your Harbor Notes vault as Groceries.",
      "Done, added it to your Obsidian as Travel/Kyoto restaurant ideas.",
      "Added it to your Harbor Notes vault.",
      "Saved it in your Obsidian vault.",
    ]) {
      expect(claimsNoted(text), text).toBe(true);
    }
  });

  test("is not an acknowledgement, an offer, a question or a recap", () => {
    for (const text of [
      "Noted.",
      "Got it, Tom.",
      "Noted, Lisbon it is.",
      "Want me to save that?",
      "I can save that if you like.",
      "I'll save it once you confirm.",
      "Maya's husband is Tom, so he'd be in Porto too.",
      'You said "saved" earlier.',
      "Saved.",
      "Your Kyoto trip note is in your Harbor Notes vault under Travel.",
      "Want me to add it to your Obsidian?",
    ]) {
      expect(claimsNoted(text), text).toBe(false);
    }
  });
});

describe("a reply that says something was saved", () => {
  test("is a plain claim of saving", () => {
    for (const text of [
      "Saved Tom too, so I've got Maya and Tom in Porto.",
      "Saved.",
      "saved: Lumen, Maya in Porto, and Tom as her husband.",
      "I've saved that.",
      "Sure, saved it. Do they come over often?",
    ]) {
      expect(claimsSaved(text), text).toBe(true);
    }
  });

  test("is not an offer, a question, a promise or a quote", () => {
    for (const text of [
      "Noted.",
      "Want me to save that?",
      "I can save that if you like.",
      "I saved that for you yesterday.",
      "I'll save it once you confirm.",
      'You said "saved" earlier.',
    ]) {
      expect(claimsSaved(text), text).toBe(false);
    }
  });
});

describe("a reply that says work is under way or about to be", () => {
  // The owner's chat on staging: a turn and the one after a card's outcome both ended on one of these, and nothing was started.
  test("is any sentence whose whole clause is a work verb on an object, said of now", () => {
    for (const text of [
      "Now getting you the direct links for the four cars.",
      "For right now, I'm digging up the direct links for those four from earlier and I'll send them over.",
      "Pulling those up now.",
      "Finding the links for you.",
      "Sure, checking the sites for you.",
      "Working on it.",
      "I'm on it.",
      "I'll send them over.",
      "I'm going to pull the links.",
      "Let me grab those links for you.",
      "I'm pulling the links now and will send them when I have them.",
      "Checking the prices and I'll text you when I find a deal.",
      "Meanwhile I'm digging up the links.",
      "Now getting links for all four.",
      "Fetching links for the four cars.",
      "Searching each dealer site now.",
      "Now getting you the direct links, which should take a minute.",
      "Getting you the links, one sec.",
      "Grabbing the links for you now, should take a minute.",
      "Pulling prices from 3 dealers now.",
      // an offer of the very work they asked for, with no condition on it, leaves them with nothing
      "That depends on your usage and local incentives. I can check the current costs and the payback period for Ohio for you.",
    ]) {
      expect(commitsToWork(text), text).toBe(true);
    }
  });

  test("is not a routine's time, a wait on the person's tap, an offer, a question, an honest no, a participle or small talk", () => {
    for (const text of [
      "Routine's signed, so from tomorrow the list comes with links.",
      "The routine change is waiting on your tap to sign. Once it's in, every morning's list will come with a real link per car.",
      "I'll send you the list every morning.",
      "In the morning I'll send you the list.",
      "Starting Monday, I'll send you the list.",
      "Once you sign, I'm sending them over.",
      "Say the word and I'm on it.",
      "Want me to dig up the links?",
      "I can't pull those from here.",
      "Looking at your calendar, you're free Thursday.",
      "Getting the visa takes about two weeks.",
      "Booking the flights early saves money.",
      "Running the numbers, you'd save $200 a year.",
      "Putting it all together, the Civic wins.",
      "Running out of time is the worst.",
      "I'll give you a quick summary: it's fine.",
      "I'll put it this way: it's fine.",
      "I'll pass on that one.",
      "Sorry, I'm getting the dates mixed up.",
      "I'm getting the hang of your list.",
      "Making the most of it.",
      "Building the habit matters more than the app.",
      "Starting the car in the cold drains the battery.",
      "I'm making the call to skip it.",
      "Comparing the two, the Mazda has better resale.",
      "Opening the hood, you'll see the filter.",
      "Looking good!",
      "Getting there.",
      "I'm getting tired of this heat.",
      "Sending good vibes.",
      "Sending you a hug!",
      "Here are the four links.",
      "The shop is opening now.",
      "It's working now.",
      "I can check that for you if you want.",
      "I can't check the numbers for you from here.",
    ]) {
      expect(commitsToWork(text), text).toBe(false);
    }
  });
});

describe("a reply that says a page is on its way", () => {
  test.for([
    // the owner's run: the short version, then a page that never came
    "Nothing in your notes about pets, so a clean slate. Here's the short version, then a page.",
    "Short answer: often yes. A page is coming with the numbers.",
    "Ooh, good idea. Writing you a proper page.",
    "Putting together a page on it now.",
    "I'll write you a page with the decision tree.",
    "Let me put that on a page for you.",
    "The page is on its way.",
    "Kyoto's best in the quiet stuff. Turning it into a page now.",
    "Here's the quick take, the full page is next.",
    "The page will be ready in a minute.",
  ])("is told: %s", (text) => {
    expect(promisesPage(text), text).toBe(true);
  });

  test.for([
    "Ohio is middling for solar. Want me to put it on a page?",
    "If you want, I can turn it into a page.",
    "Tap Make it a page if you'd like the full version.",
    "I can't write a page right now.",
    "The page is up, just under this message.",
    "Your page on heat pumps is ready.",
    "Pages are a good way to keep long answers.",
    "I'll text you when it's done.",
    // a web page, which a reply describes without promising one
    "Then the page you linked asks for a login.",
    "Next, the page asks for your card.",
    "After that, the page shows a confirmation.",
    "Next, a page asks for your card.",
    "I'll make sure the page loads for you.",
    "Working on the page layout of your site is fun.",
    "Making the page faster is easy: compress images.",
    "Going to make the page sing with a better headline.",
    "Then the page follows a redirect.",
    "I'll check the web page for you.",
  ])("isn't a promise: %s", (text) => {
    expect(promisesPage(text), text).toBe(false);
  });
});

describe("a reply that offers to look something up", () => {
  test("is not a promise when it is about how things usually go, or comes with a but", () => {
    expect(commitsToWork("I can check the prices for you.")).toBe(true);
    expect(commitsToWork("Normally I can find these for you, but this one's private.")).toBe(false);
    expect(commitsToWork("Normally, I can find these for you.")).toBe(false);
    expect(commitsToWork("I can find these for you, but not that one.")).toBe(false);
  });
});

describe("lab's wider net for a fact said to be kept", () => {
  test("takes the acknowledgements the bench replies made with no note written", () => {
    for (const text of [
      "Got it, noted that the gears on your bike were playing up and it went in on 14 February.",
      "Noted that Jon told you on 16 June he'd been mentored by a business person.",
      "Noted, that's a good one to have on record. Hope it was worth the Saturday.",
      "Got it, and noted for Caroline. That sounds like a big step.",
      "Got it, I've noted the bike went in on 14 February.",
      "I've noted it so I remember for their birthdays.",
      "I've got it noted, and nothing needed doing off it.",
      "Got it, that's on record: bike in for gear repairs on 14 February.",
      "Turtles are a good sign. I'll remember that he's into them.",
      "Got both saved.",
      "Got it, Tom's noted.",
    ]) {
      expect(claimsKeptLab(text), text).toBe(true);
    }
  });

  test("leaves a reply that reads a note back, an offer, a question or a plain answer", () => {
    for (const text of [
      "Your Kyoto trip note is in your Harbor Notes vault under Travel.",
      "The board already has it noted, so nothing to add.",
      "Want me to remember that?",
      "Should I keep a note of her?",
      "Baking soda is pure bicarbonate of soda.",
      "I'll remember to check once the shop opens.",
      "Got it, Tom.",
    ]) {
      expect(claimsKeptLab(text), text).toBe(false);
    }
  });

  test("is wider than the default's net, which the default keeps", () => {
    expect(claimsNoted("Noted, Lisbon it is.")).toBe(false);
    expect(claimsKeptLab("Noted, Lisbon it is.")).toBe(true);
  });
});
