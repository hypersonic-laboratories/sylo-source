/**
 * Pastes for the classifier's tests (./memory-paste.test.ts): replies shaped as ChatGPT, Claude and Gemini write them to the app's own
 * EXPORT_PROMPT, in their different styles, and the pastes that are not that. Every person, address and place here is made up; the
 * addresses are example.com or example.invalid.
 */

export type PasteFixture = {
  name: string;
  text: string;
  /** What the check says with nothing to go on but the text. */
  plain: "import" | "ask" | "message";
  /** What it says when the Import card was shown or an AI app was just opened. */
  withContext: "import" | "ask" | "message";
};

// ───────────────────────────────────────── true: a reply to EXPORT_PROMPT

export const TRUE_PASTES: PasteFixture[] = [
  {
    name: "ChatGPT, one fact a line with dashes, as the prompt asks",
    text: `- Prefers concise answers with the recommendation first
- Lives in Lisbon, in the Alfama neighbourhood
- Works as a product designer at a small studio
- Has a daughter named Maya who is seven
- Is married to Mira, who is a nurse
- Takes coffee black and tea with milk
- Plays the cello on Wednesday evenings
- Is allergic to penicillin
- Usually works from home on Fridays
- Dislikes long phone calls and prefers email
- Is planning a trip to Porto in March
- Drives an old green Volvo estate
- Has a dog called Pepper
- Prefers the aisle seat on long flights`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "ChatGPT, labelled facts run together in paragraphs",
    text: `Event: March 23, 2026: Leo turned two. Person: Mira: My wife. Fact: Works as a product designer at a small studio. Preference: I dislike long phone calls. Fact: Lives in Lisbon. Commitment: Pays the studio rent on the first of the month.

Person: Maya: My daughter, seven years old. Interest: Plays the cello on Wednesdays. Preference: Takes coffee black. Fact: Is allergic to penicillin. Event: May 12: Mira's birthday. Fact: Has a dog called Pepper.`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "ChatGPT, labelled lines",
    text: `Fact: Lives in Lisbon
Fact: Works as a product designer
Person: Mira: My wife, a nurse
Person: Maya: My daughter, seven years old
Preference: I take coffee black
Preference: I dislike long phone calls
Interest: Plays the cello
Event: May 12: Mira's birthday
Commitment: Picks Maya up from school on Tuesdays
Fact: Has a dog called Pepper`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "ChatGPT, numbered",
    text: `1. Lives in Lisbon, in the Alfama neighbourhood
2. Works as a product designer at a small studio
3. Is married to Mira
4. Has a daughter named Maya
5. Prefers concise answers
6. Plays the cello
7. Is allergic to penicillin
8. Takes coffee black
9. Has a dog called Pepper
10. Usually works from home on Fridays`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "ChatGPT, with a lead-in and trailing commentary",
    text: `Here is what I remember about you:

- Lives in Lisbon
- Works as a product designer
- Is married to Mira
- Has a daughter named Maya
- Prefers concise answers
- Plays the cello on Wednesdays
- Is allergic to penicillin
- Has a dog called Pepper

Let me know if you'd like me to add or correct anything!`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "ChatGPT, under headings",
    text: `### Work
- Works as a product designer at a small studio
- Usually works from home on Fridays
- Prefers email to phone calls

### Family
- Is married to Mira, who is a nurse
- Has a daughter named Maya who is seven
- Has a dog called Pepper

### Health
- Is allergic to penicillin
- Walks to work most days

### Interests
- Plays the cello
- Likes bifanas and strong coffee`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "Claude, second person under a lead-in",
    text: `Here's what I know about you from our conversations:

- You live in Austin, Texas
- You work as a backend engineer at a logistics company
- You are married to Priya
- You have a son named Arjun who is nine
- You prefer short, direct answers without much preamble
- You are training for a half marathon in April
- You are vegetarian
- Your sister Anika lives in Seattle
- You usually read on the train to work

That's everything I have saved at the moment.`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "Claude, bold headings and bullets",
    text: `**Work**
- Backend engineer at a logistics company
- Works mostly in Go and Postgres
- Prefers async updates over meetings

**Family**
- Married to Priya
- Son Arjun is nine
- Sister Anika lives in Seattle

**Preferences**
- Likes short, direct answers
- Vegetarian
- Drinks green tea in the morning

**Plans**
- Training for a half marathon in April`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "Claude, bullets with category labels",
    text: `- **Location**: Austin, Texas
- **Occupation**: Backend engineer at a logistics company
- **Family**: Married to Priya, with a son named Arjun
- **Diet**: Vegetarian
- **Hobbies**: Running, reading on the train, cooking
- **Communication style**: Prefers short, direct answers
- **Goals**: Run a half marathon in April
- **Languages**: English and Hindi`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "Claude, bullets with a dot",
    text: `• You live in Austin
• You work as a backend engineer
• You are married to Priya
• You have a son named Arjun
• You prefer short, direct answers
• You are vegetarian
• You run in the early mornings
• You are saving for a house`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "Gemini, asterisk bullets in second person",
    text: `* You live in Manchester.
* You work as a primary school teacher.
* You have a cat called Biscuit.
* Your partner is called Sam.
* You prefer to be called Jo.
* You like walking in the Peak District at weekends.
* You are learning Italian.
* You are allergic to hazelnuts.
* Your mother's birthday is on 3 June.`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "Gemini, with an introduction, bold headings and a closing line",
    text: `Based on our conversations and the info you saved, here is what I know about you:

**Personal**
* You live in Manchester.
* Your partner is called Sam.
* You have a cat called Biscuit.

**Work**
* You work as a primary school teacher.
* You usually mark books on Sunday evenings.

**Interests**
* You like walking in the Peak District.
* You are learning Italian.
* You are allergic to hazelnuts.

I hope this helps! Let me know if you want me to update any of it.`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "a reply written in the first person, as a person would type it",
    text: `- I live in Toronto
- I work as a freelance photographer
- I have two kids, Noah and Ella
- My wife is called Dana
- I'm allergic to shellfish
- I prefer replies in plain language
- My favourite coffee shop is on Queen Street
- I'm learning to play the guitar`,
    plain: "ask",
    withContext: "import",
  },
  {
    name: "ChatGPT, written about the user",
    text: `- User is a product designer based in Lisbon
- User prefers concise answers with the recommendation first
- User is married to Mira and has a daughter named Maya
- User plays the cello and practises on Wednesday evenings
- User is allergic to penicillin
- User drinks coffee black and tea with milk
- User is planning a trip to Porto in March
- The user's dog is called Pepper
- The user usually works from home on Fridays`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "Gemini, saved info with a name and a birthday",
    text: `* Your name is Jo Marsh.
* Your birthday is on 14 September.
* You live in Manchester with your partner, Sam.
* You work as a primary school teacher at a school near the canal.
* You have a cat called Biscuit.
* You like to be sent a short summary before a long answer.
* You are learning Italian and plan to visit Verona in June.
* You are allergic to hazelnuts.`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "twenty short facts",
    text: `- Vegetarian
- Allergic to penicillin
- Left-handed
- Born in Porto
- Lives in Lisbon
- Married to Mira
- Has one daughter
- Speaks Portuguese and English
- Works as a designer
- Plays the cello
- Drinks coffee black
- Drives a Volvo
- Has a dog
- Runs on Sundays
- Reads on the train
- Prefers email
- Dislikes long calls
- Owns a flat in Alfama
- Likes bifanas
- Usually wakes at six`,
    plain: "import",
    withContext: "import",
  },
  {
    name: "five facts: not enough to be sure",
    text: `- Lives in Lisbon, in the Alfama neighbourhood
- Works as a product designer at a small studio
- Is married to Mira, who is a nurse
- Has a daughter named Maya who is seven
- Prefers concise answers with the recommendation first`,
    plain: "ask",
    withContext: "import",
  },
  {
    name: "four facts: not enough to be sure",
    text: `- Lives in Manchester, close to the canal
- Works as a primary school teacher
- Has a cat called Biscuit, who is nine
- Is allergic to hazelnuts and some kinds of pollen`,
    plain: "ask",
    withContext: "import",
  },
];

// ───────────────────────────────────────── false: pastes that are not a reply to EXPORT_PROMPT

export const FALSE_PASTES: PasteFixture[] = [
  {
    name: "a pasted email",
    text: `From: Dana Whitfield <dana@example.com>
To: Alex <alex@example.invalid>
Subject: Notes from Thursday

Hi Alex,

Thanks for making the time on Thursday. Here is where we landed:

- The launch date moves to the 14th
- Priya will own the migration plan
- Legal still needs to review the new terms
- We need a decision on the vendor by Friday

Can you let me know if I have missed anything? I will send the full notes round after the weekend.

Best,
Dana`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a shopping list",
    text: `- Milk
- Eggs
- Sourdough loaf
- Bananas
- Cherry tomatoes
- Chicken thighs
- Basmati rice
- Greek yoghurt
- Olive oil
- Dishwasher tablets
- Oat milk
- Cheddar`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a shopping list in sentences",
    text: `- Get two litres of milk
- Pick up a dozen eggs
- Buy a sourdough loaf
- Grab some bananas
- Get chicken thighs for Sunday
- Buy dishwasher tablets
- Pick up the dry cleaning
- Get stamps`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a meeting agenda",
    text: `Weekly product sync, Tuesday 10:00

1. Welcome and introductions (5 min)
2. Review of last week's actions (10 min)
3. Dana is presenting the Q3 roadmap (20 min)
4. Budget and hiring update (15 min)
5. Customer feedback from the beta (10 min)
6. Open questions and any other business (5 min)
7. Agree owners and next steps (5 min)`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a to-do list for Sylo",
    text: `- Book the dentist for next week
- Call mum on Sunday
- Pay the electricity bill
- Renew the car insurance
- Reply to Dana about the launch
- Order a birthday present for Maya
- Cancel the gym membership
- Schedule the boiler service
- Email the landlord about the leak`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a to-do list in the first person",
    text: `- I need to book the dentist
- I should call my mum this weekend
- I have to renew my passport before May
- Remind me to pay the electricity bill
- I want to find a cheaper car insurance
- Don't forget Maya's birthday present
- I need to cancel my gym membership
- Please add the boiler service to my calendar`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a to-do list that mentions the person's family",
    text: `- Call my mum on Sunday
- Pick up my dry cleaning
- Book my flight to Lisbon
- Buy my wife flowers
- Take my dog to the vet
- Renew my passport
- Send my sister the photos
- Pay my share of the rent`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a pasted code snippet in a fence",
    text: `Can you tell me why this fails?

\`\`\`ts
export function total(items: { price: number; qty: number }[]): number {
  let sum = 0;
  for (const item of items) {
    sum += item.price * item.qty;
  }
  return sum;
}

console.log(total([{ price: 2, qty: 3 }, { price: 5, qty: 1 }]));
\`\`\``,
    plain: "message",
    withContext: "message",
  },
  {
    name: "code with no fence",
    text: `const items = [];
for (let i = 0; i < 10; i++) {
  items.push({ id: i, name: "item " + i });
}
function find(id) {
  return items.find((item) => item.id === id);
}
export default function App() {
  const [open, setOpen] = useState(false);
  return <button onClick={() => setOpen(!open)}>Toggle</button>;
}`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a long question",
    text: `I am trying to decide between two flats. One is closer to work but has no outdoor space, and the other is a thirty minute commute but has a small balcony and a lower rent. I have a dog who needs to be walked twice a day, and my partner works from home three days a week. How should I think about this? What would you ask me before I decide? And is there a good way to compare the real monthly cost once the commute is included?`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a list of questions",
    text: `- What is the cheapest way to get from the airport to the city centre?
- Which neighbourhood is best for a first visit?
- How early should I book the museum tickets?
- Is the tram pass worth it for three days?
- Where can I find a good vegetarian restaurant near the river?
- Can you suggest a day trip that doesn't need a car?`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a recipe",
    text: `Lemon and herb chicken

Ingredients
- 4 chicken thighs
- 2 lemons
- 3 cloves of garlic
- 1 tbsp olive oil
- A handful of thyme
- Salt and pepper

Method
1. Heat the oven to 200C.
2. Rub the chicken with oil, garlic and thyme.
3. Squeeze over the lemons and season well.
4. Roast for 40 minutes until golden.
5. Rest for ten minutes before serving.`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "song lyrics",
    text: `I walked along the river in the rain
Counting all the windows, one by one
You were somewhere on the evening train
And the night was only just begun

Oh, carry me home when the lights go low
Carry me home where the quiet rivers flow
I never knew how far a heart could go
Carry me home, carry me home

The morning came with silver on the street
And I was still awake and thinking of you
Every step I took was out of beat
But somehow I knew what to do`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a list of names",
    text: `- Dana Whitfield
- Priya Raman
- Anika Raman
- Jo Marsh
- Sam Okafor
- Leo Fontaine
- Mira Santos
- Noah Bergstrom
- Ella Bergstrom
- Arjun Raman`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a list of contacts with phone numbers",
    text: `Dana Whitfield: 555-0101
Priya Raman: 555-0102
Anika Raman: 555-0103
Jo Marsh: 555-0104
Sam Okafor: 555-0105
Leo Fontaine: 555-0106
Mira Santos: 555-0107`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a pasted article",
    text: `The city council has voted to extend the tram line to the eastern suburbs, ending a decade of debate over the route. Supporters say the extension will cut journey times by a third and take thousands of cars off the main road each morning.

Opponents argue that the money would be better spent on buses, which they say can be running within a year rather than five. The council's own report estimates the cost at just over two hundred million, with construction expected to begin in the spring.

Residents along the proposed route have mixed feelings. Some welcome the prospect of a station nearby, while others worry about noise and disruption during the works. A public meeting is planned for next month, where engineers will present the final plans.

The transport minister called the vote a turning point for the region, adding that further extensions could follow if passenger numbers meet expectations. The first trams are due to run in four years.`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "an article with a few bullet takeaways",
    text: `Five habits of people who sleep well

Sleep researchers keep returning to the same few findings. Here is a summary of what the evidence supports:

- They keep a regular wake-up time, even at weekends
- They get daylight in the first hour of the day
- They stop caffeine by early afternoon
- They keep the bedroom cool and dark
- They avoid screens in the last half hour before bed

None of this is complicated, but consistency matters more than any single change.`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "how-to bullets addressed to you",
    text: `- You can reset the router by holding the button for ten seconds
- You should wait for the light to turn green
- You will need your network name and password
- You must reconnect every device afterwards
- You may need to update the firmware
- You can check the status in the app
- You should not unplug it during the update`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a travel itinerary",
    text: `- Day 1: Arrive in Lisbon, check into the hotel in Alfama
- Day 2: Walk to the castle, lunch in Mouraria
- Day 3: Train to Sintra, visit the palace
- Day 4: Tram 28 to Estrela, evening in Bairro Alto
- Day 5: Day trip to Cascais, back for dinner
- Day 6: Belem tower and the pastry shop
- Day 7: Fly home`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "pros and cons",
    text: `Pros
- Shorter commute
- Lower rent
- Quieter street
- Room for a desk

Cons
- No outdoor space
- Smaller kitchen
- Further from friends
- Older boiler`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a project status update",
    text: `Project: Atlas migration
Owner: Dana Whitfield
Status: On track
Next milestone: Cutover rehearsal on the 14th
Risk: Vendor sign-off is still pending
Blocker: None
Budget: Within 5 percent of plan`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "the app's own prompt pasted back",
    text: `List everything you remember about me from our conversations and your saved memories: my preferences, the people in my life, my work, places I go, routines, plans and interests.

Write one fact per line, as a short plain sentence starting with "- ". Only facts about me. No headings, no commentary, and nothing about this request. Leave out other people's home addresses, and order, tracking and confirmation numbers.`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a message to Sylo with a list in it",
    text: `Sylo, can you help me plan Maya's birthday party? Here is what I have so far:

- Saturday afternoon, around two
- About ten kids from her class
- A cake from the bakery on the corner
- Games in the garden if the weather is dry
- Pizza for lunch

Could you suggest a schedule and draft the invitation for me?`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a description of a product, in the verbs a memory is written with",
    text: `- Uses Postgres for storage and Redis for the queue
- Runs on a single small instance behind a proxy
- Takes a JSON body and returns the same shape
- Has a dark mode and a compact table view
- Is written in Go with a thin React front end
- Needs a restart after each config change
- Keeps a week of logs on disk
- Supports single sign-on through any OIDC provider`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a short list of three facts",
    text: `- Lives in Lisbon
- Works as a product designer
- Has a dog called Pepper`,
    plain: "message",
    withContext: "message",
  },
  {
    name: "a short note with one fact",
    text: "Just so you know, I live in Lisbon and work as a product designer, and my wife Mira is a nurse. We have a daughter named Maya and a dog called Pepper, so weekends are busy.",
    plain: "message",
    withContext: "message",
  },
];

// ───────────────────────────────────────── in between: facts about the person's life, in no particular app's voice

/** Never imported without context, and asked about; with context (an AI app just opened, or the Import card) they are taken as a reply. */
export const AMBIGUOUS_PASTES: PasteFixture[] = [
  {
    name: "a family schedule for Sylo to keep in mind",
    text: `- Maya has a dentist appointment on Tuesday at four
- Mira works late on Thursday
- Dana is visiting on Saturday morning
- The boiler is being serviced on Monday
- Pepper needs her booster next month
- Noah's football match is at ten on Sunday
- Mira's birthday is on 12 May`,
    plain: "ask",
    withContext: "import",
  },
];
