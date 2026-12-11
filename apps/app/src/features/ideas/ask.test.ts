import { describe, expect, it } from "vitest";

import { askOf } from "./ask";

// Titles as the planner wrote them in the round-10 eval and the final owner check, and what the person says to Sylo for each.
const TABLE: readonly (readonly [string, string])[] = [
  ["I can draft a note to Tom about the 80 dollars you owe him", "Can you draft a note to Tom about the 80 dollars I owe him?"],
  ["I can put together a plan for your mum's 60th around her gardening", "Can you put together a plan for my mum's 60th around her gardening?"],
  ["I can find the steps to cancel your old Spotify family plan", "Can you find the steps to cancel my old Spotify family plan?"],
  ["I can draft what to say when you book the dentist", "Can you draft what to say when I book the dentist?"],
  ["I can find MOT options and get you ready to book", "Can you find MOT options and get me ready to book?"],
  ["I can find a chickpea dinner you can cook in under 30 minutes", "Can you find a chickpea dinner I can cook in under 30 minutes?"],
  ["I can find books like Piranesi for you", "Can you find books like Piranesi for me?"],
  ["I can help you pull together the offsite budget figures for Kunwar", "Can you help me pull together the offsite budget figures for Kunwar?"],
  ["I can keep a simple note of what Bluefin owes and when you chased", "Can you keep a simple note of what Bluefin owes and when I chased?"],
  ["I can list what to sort before you cancel the old broadband", "Can you list what to sort before I cancel the old broadband?"],
  ["I can look up a ceramic workshop you could do with Maria", "Can you look up a ceramic workshop I could do with Maria?"],
  ["I can put the dentist follow-up in front of you before 3 November", "Can you put the dentist follow-up in front of me before 3 November?"],
  ["I can put the tax return deadline into a plan you can start now", "Can you put the tax return deadline into a plan I can start now?"],
  ["I can put together a simple routine to help you remember the dentist", "Can you put together a simple routine to help me remember the dentist?"],
  ["I can work out how many boxes and what kind you need for the move", "Can you work out how many boxes and what kind I need for the move?"],
  ["I can pull together what you told me about the offsite budget for Kunwar", "Can you pull together what I told you about the offsite budget for Kunwar?"],
  ["I can plan how to hand over the sourdough starter when you move", "Can you plan how to hand over the sourdough starter when I move?"],
  ["I can draft you a short note to your landlord", "Can you draft me a short note to my landlord?"],
  ["I can remind you to renew your passport", "Can you remind me to renew my passport?"],
  ["I can find the bill your landlord says you owe", "Can you find the bill my landlord says I owe?"],
  ["I can check the steps to renew your passport", "Can you check the steps to renew my passport?"],
  ["I can write back to the friend you promised a visit", "Can you write back to the friend I promised a visit?"],
  ["I can tell you what the lease says about the deposit", "Can you tell me what the lease says about the deposit?"],
  ["I can list what to sort before you buy moving boxes", "Can you list what to sort before I buy moving boxes?"],
];

describe("Let's do it's request", () => {
  it.each(TABLE)("%s", (title, request) => {
    expect(askOf(title)).toBe(request);
  });

  it("leaves no you or your behind but the one that asks", () => {
    for (const [title] of TABLE.filter(([each]) => !/\bme\b/u.test(each))) {
      expect(askOf(title)?.replace(/^Can you /u, "")).not.toMatch(/\b(?:you|your|yours)\b/iu);
    }
  });

  it("asks for each capability starter in words written for it, leaving the open word for the person to finish", () => {
    expect(askOf("I can make you a visual deep dive")).toBe("Make me a visual deep dive on ");
    expect(askOf("I can brief you each morning on what you're into")).toMatch(
      /^Can you set up a routine that gives me a news briefing every morning on the things I'm into\? I follow $/u,
    );
    expect(askOf("I can watch for deals on things you want")).toMatch(/^Can you set up a routine that watches for deals and discounts.*I'm after $/u);
    expect(askOf("Connect your email and I'll brief you each morning on what matters")).toMatch(/^Can you set up a routine that briefs me each morning/u);
    expect(askOf("I can watch a price for you")).toMatch(/^Can you watch a price for me/u);
    expect(askOf("I can bring over what ChatGPT knows")).toBe("Can you bring over what ChatGPT knows about me?");
    expect(askOf("I can remind you every Monday")).toBe("Can you remind me every Monday to ");
    // a list made before the set changed still asks as it did
    expect(askOf("I can take one small errand off your hands")).toBe("Can you take a small errand off my hands?");
  });

  it("is nothing for a title that is not an offer", () => {
    expect(askOf("Your week")).toBeUndefined();
  });
});
