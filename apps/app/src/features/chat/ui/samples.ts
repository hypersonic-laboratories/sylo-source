/**
 * Sample `sylo-ui` blocks, for the lab (/lab?section=genui) and the sample chat's dev states (/chat?state=ui-…). Each is written as the
 * loop's model would write it: the root first, one statement a line, the words around it standing on their own. Dev only: nothing here
 * reaches a person's chat.
 */

/** A reply: its words, a block, and words after (any of them may be empty). */
export type SampleReply = { readonly prompt: string; readonly before: string; readonly block: string; readonly after?: string };

const lines = (...each: string[]) => each.join("\n");

export const SAMPLE_BLOCKS = {
  table: lines(
    "root = Stack([t, b])",
    't = Table([["", "Ryanair FR812", "easyJet U2 8541"], ["Departs", "06:40 STN", "09:15 LGW"], ["Arrives", "09:35 LIS", "12:05 LIS"], ["Bag", "+£25", "Included"], ["Price", "£48", "£61"]], "Friday, London to Lisbon")',
    'b = Buttons([Button("Hold easyJet"), Button("Other days")])',
  ),
  wideTable: lines(
    "root = Stack([t])",
    't = Table([["", "Mon", "Tue", "Wed", "Thu", "Fri"], ["Lisbon", "24° sun", "23° sun", "21° cloud", "19° rain", "22° sun"], ["Porto", "20° cloud", "19° rain", "18° rain", "19° cloud", "21° sun"], ["Faro", "27° sun", "27° sun", "26° sun", "25° sun", "26° sun"]], "Next week")',
  ),
  /** A table whose cells name web pages: each address is a link, shown short (the listings below are examples). */
  linkTable: lines(
    "root = Stack([t])",
    't = Table([["Year / trim", "Listing"], ["2024 Long Range AWD", "https://example.com/vehicle/2024-Tesla-Model-Y-Long-Range-AWD/5YJYGDEEXRA239340"], ["2024 Long Range AWD, white int.", "https://listings.example.org/vehicle/2024-Tesla-Model-Y-Long-Range/7SAYGDEE5RF074655"], ["2024 Long Range RWD", "https://www.example.net/cars-for-sale/used-cars/listing/7SAYGDED1RF192533/2024-tesla-model-y-long-range-rwd-san-leandro-ca"], ["2024 Long Range", "example.com/Used-San+Francisco/2024-Tesla-Model+Y+Long+Range/7SAYGDED6RF180863"], ["The language", "https://en.wikipedia.org/wiki/Python_(programming_language)"], ["A page with a bracket", "https://example.com/a_b_(c)"], ["Written with a label", "[the docs](https://en.wikipedia.org/wiki/Python_(programming_language))"]], "Listings")',
  ),
  options: lines(
    "root = Stack([o])",
    'o = Options([Option("Cervejaria Ramiro", "Seafood, loud, no bookings. Go before 7."), Option("Taberna da Rua das Flores", "Small plates, a short wait, cash only."), Option("Prado", "Seasonal, calm, book a day ahead.")])',
  ),
  place: lines("root = Stack([p])", 'p = Place("Casa Lume", "Rua da Rosa 12, 1200-385 Lisbon", "Ask for the terrace. Closed Mondays.")'),
  flight: lines("root = Stack([f])", 'f = Flight("easyJet", "U2 8541", "LGW", "LIS", "09:15", "12:05", "£61")'),
  fares: lines(
    "root = Stack([f])",
    'f = Fares([Fare("JetBlue", "SFO", "JFK", "12:30pm", "9:06pm", "5h 36m", "Nonstop", "$313", "Bag extra", "Kayak"), Fare("Delta", "SFO", "JFK", "7:15am", "3:55pm", "5h 40m", "Nonstop", "$338", "Carry-on included", "Delta.com"), Fare("United", "SFO", "EWR", "9:40am", "9:12pm", "8h 32m", "1 stop · DEN", "$264", "Bag extra", "Kayak"), Fare("American Airlines", "SFO", "JFK", "6:00am", "4:45pm", "5h 45m", "Nonstop", "$352", "First bag included", "aa.com")], "SFO to JFK, Friday Nov 6")',
  ),
  stays: lines(
    "root = Stack([s])",
    's = Stays([Stay("Wythe Hotel", "Williamsburg, Brooklyn", "$289 a night", "9.1", "Free cancellation until Nov 4", "Booking.com"), Stay("The Williamsburg Hotel", "Williamsburg, Brooklyn", "$264 a night", "8.7", "Breakfast included", "Hotels.com"), Stay("Hotel Le Jolie", "McCarren Park, Brooklyn", "$198 a night", "8.4", "Non-refundable", "Booking.com"), Stay("Box House Hotel", "Greenpoint, Brooklyn", "$176 a night", "8.2", "Free cancellation until Nov 3", "Expedia")], "Brooklyn, Nov 6 to 8")',
  ),
  // as a model writes them: the price says what it is for, the note holds the dates, the cancellation terms and why, and the names run long
  faresLong: lines(
    "root = Stack([f])",
    'f = Fares([Fare("American Airlines", "SFO", "JFK", "6:00am", "4:45pm", "5h 45m", "Nonstop", "$1,313.99 total with taxes", "First bag included", "aa.com"), Fare("Scandinavian Airlines", "SFO", "JFK", "9:40am", "9:12pm", "8h 32m", "1 stop · DEN", "$578 total for 2 passengers", "Bag extra", "Kayak"), Fare("JetBlue", "SFO", "JFK", "12:30pm", "9:06pm", "5h 36m", "Nonstop", "$313")], "SFO to JFK, Friday Nov 6")',
  ),
  staysLong: lines(
    "root = Stack([s])",
    's = Stays([Stay("The Williamsburg Hotel & Residences Brooklyn", "Williamsburg, Brooklyn", "$578 total for 2 nights", "9.1", "Nov 6 to 8 · Free cancellation until Nov 4 · Breakfast included", "Booking.com"), Stay("Wythe Hotel", "Williamsburg, Brooklyn", "$289 a night, taxes extra", "8.7", "Nov 6 to 8 · Non-refundable · Rooftop bar", "Hotels.com"), Stay("Hotel Le Jolie", "McCarren Park, Brooklyn", "$396 total ($198 a night)", "8.4", "Nov 6 to 8 · Free cancellation", "Expedia")], "Brooklyn, Nov 6 to 8")',
  ),
  faresMany: lines(
    "root = Stack([f])",
    'f = Fares([Fare("JetBlue", "SFO", "JFK", "12:30pm", "9:06pm", "5h 36m", "Nonstop", "$313", "Bag extra", "Kayak"), Fare("Delta", "SFO", "JFK", "7:15am", "3:55pm", "5h 40m", "Nonstop", "$338", "Carry-on included", "Delta.com"), Fare("United", "SFO", "EWR", "9:40am", "9:12pm", "8h 32m", "1 stop · DEN", "$264", "Bag extra", "Kayak"), Fare("American Airlines", "SFO", "JFK", "6:00am", "4:45pm", "5h 45m", "Nonstop", "$352", "First bag included", "aa.com"), Fare("Alaska", "SFO", "JFK", "10:05am", "6:50pm", "5h 45m", "Nonstop", "$341", "Bag extra", "alaskaair.com"), Fare("Spirit", "SFO", "JFK", "5:55am", "5:10pm", "8h 15m", "1 stop · LAS", "$197", "No bags", "Kayak"), Fare("Frontier", "SFO", "EWR", "11:20am", "11:30pm", "9h 10m", "1 stop · DEN", "$189", "No bags", "Kayak"), Fare("Sun Country", "SFO", "JFK", "1:00pm", "10:45pm", "6h 45m", "1 stop · MSP", "$226", "Bag extra", "Kayak")], "SFO to JFK, Friday Nov 6")',
  ),
  stayOne: lines(
    "root = Stack([s])",
    's = Stays([Stay("Wythe Hotel", "Williamsburg, Brooklyn", "$578 total for 2 nights", "9.1", "Nov 6 to 8 · Free cancellation until Nov 4", "Booking.com")])',
  ),
  checklist: lines(
    "root = Stack([c])",
    'c = Checklist("Before Friday", ["Passport", "EU plug adapter", "Print the boarding pass", "Tell Ana the flight number"])',
  ),
  timeline: lines(
    "root = Stack([t])",
    't = Timeline([Step("09:00", "Breakfast at Dear Breakfast", "Book ahead, it fills by 9:30"), Step("11:00", "Tram 28 to Graça"), Step("13:30", "Lunch at Prado"), Step("16:00", "Miradouro da Senhora do Monte", "Best light after four"), Step("20:00", "Dinner at Cervejaria Ramiro")])',
  ),
  stats: lines(
    "root = Stack([s])",
    's = Stats([Stat("Spent", "£412", "+12%"), Stat("Eating out", "£138", "−8%"), Stat("Transport", "£64"), Stat("Left this month", "£1,180")])',
  ),
  chart: lines("root = Stack([c])", 'c = Chart("bar", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], [12, 30, 18, 42, 24, 64, 20], "Spend this week, £")'),
  line: lines("root = Stack([c])", 'c = Chart("line", ["Jun", "Jul", "Aug", "Sep", "Oct"], [8200, 9100, 8800, 10400, 11250], "Steps a day")'),
  link: lines(
    "root = Stack([l])",
    'l = Link("https://www.timeout.com/lisbon/restaurants/best-restaurants-in-lisbon", "The best restaurants in Lisbon", "Updated monthly by local critics, with prices.")',
  ),
  buttons: lines("root = Stack([b])", 'b = Buttons([Button("Yes, book it"), Button("Earlier flight"), Button("Not now")])'),
  draft: lines(
    "root = Stack([b])",
    'b = Buttons([Button("Write to Ana", @Draft("Hi Ana, I land at 12:05 on Friday. Lunch?")), Button("Open the page", @OpenUrl("https://www.easyjet.com/en/flight-tracker"))])',
  ),
  /** Written pieces shown whole (rule 983): an email draft with its fields, a text to send someone, a note, a post. */
  quoteEmail: lines(
    "root = Stack([q, b])",
    'q = Quote("email", "Hi Marrielle,\\n\\nThanks for the nudge. I\'m still waiting on the three things I asked for on Wednesday before I can enable Make Payments: the final 2025 R&D credit calculation, the estimated payroll benefit, and when it would start applying to payroll.\\n\\nOnce I have those I\'ll add your account to the Make Payments section the same day.\\n\\nThanks,\\nJack", [["To", "Marrielle Reyes"], ["Subject", "Re: Make Payments access"]], @OpenUrl("https://mail.google.com/mail/u/0/#drafts"))',
    'b = Buttons([Button("Add a date for switching it on"), Button("Send it")])',
  ),
  quoteMessage: lines(
    "root = Stack([q, b])",
    'q = Quote("message", "Hey Ana! Running about 10 minutes late, traffic on the bridge. Order me a flat white if you get there first?", [["To", "Ana Diaz"]], @Draft("Hey Ana! Running about 10 minutes late, traffic on the bridge. Order me a flat white if you get there first?"))',
    'b = Buttons([Button("Make it shorter"), Button("Send it")])',
  ),
  quoteNote: lines(
    "root = Stack([q])",
    'q = Quote("note", "Run, Thursday 30 Oct\\n\\n8.2 km along the Embarcadero in 44 minutes. Legs felt heavy for the first 2 km, then easy.\\n\\nNext time: start slower, and bring water past the ferry building.", [["Title", "Thursday run"]])',
  ),
  quotePost: lines(
    "root = Stack([q, b])",
    'q = Quote("post", "Sylo is out on Android today.\\n\\nIt reads your mail and calendar so you don\'t have to, keeps your data sealed on your own devices, and texts you like a friend would.\\n\\nTry it and tell me what breaks.", [["For", "LinkedIn"]])',
    'b = Buttons([Button("Shorter"), Button("Add a link")])',
  ),
  /** A block whose second component fails its check (an unknown component, a table over its limit): those parts read as text. */
  invalid: lines(
    "root = Stack([a, w, t])",
    'a = Place("Casa Lume", "Rua da Rosa 12, Lisbon")',
    'w = Weather("Lisbon", "24°", "Sunny")',
    't = Table([["Only one column"], ["a", "b", "c", "d", "e", "f", "g"]])',
  ),
  /** The lab Heads-up: each thing is its own card with its act and "Not now", the soonest first. */
  headsUp: lines(
    "root = Stack([h])",
    'h = HeadsUp([["waiting", "Maya needs a yes for Saturday", "Dinner at 7, she holds a table until then", "email", "by 6:00 PM", ["Draft a reply to Maya", "Draft a reply to Maya"], ["Not now", "Not now: Maya needs a yes for Saturday"]], ["bill", "Power bill is due", "$142.18, autopay is off", "email", "by Tue 9:00 AM", ["Pay $142.18", "Pay $142.18"], ["Not now", "Not now: Power bill is due"]], ["package", "Headphones arrive today", "UPS, out for delivery", "tracking", null, ["Keep it", "Keep it"], ["Not now", "Not now: Headphones arrive today"]]])',
  ),
  /** A block with no root: it reads whole as text. */
  rootless: lines('t = Table([["", "A"], ["Price", "£4"]])', 'b = Buttons([Button("Go")])'),
} as const;

export type SampleName = keyof typeof SAMPLE_BLOCKS;

/** A block inside its fences, as a reply carries it. */
export const fenced = (block: string) => `\`\`\`sylo-ui\n${block}\n\`\`\``;

/** The sample chat's laid-out replies: what a person might ask, and what their Sylo lays out. */
export const SAMPLE_REPLIES: Record<
  | "flights"
  | "fares"
  | "stays"
  | "faresLong"
  | "staysLong"
  | "faresMany"
  | "stayOne"
  | "dinner"
  | "plan"
  | "money"
  | "links"
  | "events"
  | "quoteEmail"
  | "quoteMessage"
  | "quoteNote"
  | "quotePost"
  | "headsUp",
  SampleReply
> = {
  flights: {
    prompt: "Cheapest way to Lisbon on Friday morning?",
    before: "Two good options. easyJet works out cheaper once you add a bag.",
    block: SAMPLE_BLOCKS.table,
  },
  fares: {
    prompt: "Find me a flight from SFO to JFK on Friday Nov 6",
    before: "Four that work. The JetBlue nonstop is the one I'd take: the best time of day for the price.",
    block: SAMPLE_BLOCKS.fares,
  },
  stays: {
    prompt: "Any good hotels in Williamsburg for Nov 6 to 8?",
    before: "Four near the park. The Wythe is the one I'd take: you can still cancel for free.",
    block: SAMPLE_BLOCKS.stays,
  },
  faresLong: {
    prompt: "Find me a flight from SFO to JFK on Friday Nov 6",
    before: "Three that work. The American nonstop is the one I'd take: the earliest, with a bag included.",
    block: SAMPLE_BLOCKS.faresLong,
  },
  staysLong: {
    prompt: "Any good hotels in Williamsburg for Nov 6 to 8?",
    before: "Three near the park. The Williamsburg Hotel is the one I'd take: breakfast and free cancellation.",
    block: SAMPLE_BLOCKS.staysLong,
  },
  faresMany: {
    prompt: "Show me every flight from SFO to JFK on Friday Nov 6",
    before: "Eight that work. The JetBlue nonstop is the one I'd take.",
    block: SAMPLE_BLOCKS.faresMany,
  },
  stayOne: {
    prompt: "Is the Wythe free to cancel for Nov 6 to 8?",
    before: "It is the only one that fits, and you can still cancel for free.",
    block: SAMPLE_BLOCKS.stayOne,
  },
  dinner: {
    prompt: "Somewhere for dinner near Casa Lume tonight?",
    before: "Three within a short walk, all open tonight.",
    block: lines(
      "root = Stack([o, p])",
      'o = Options([Option("Cervejaria Ramiro", "Seafood, loud, no bookings. Go before 7."), Option("Taberna da Rua das Flores", "Small plates, a short wait, cash only."), Option("Prado", "Seasonal, calm, book a day ahead.")])',
      'p = Place("Cervejaria Ramiro", "Av. Almirante Reis 1, 1150-007 Lisbon", "12 minutes on foot from Casa Lume")',
    ),
    after: "Ramiro is my pick if you don't mind a queue.",
  },
  plan: {
    prompt: "Plan Saturday for me and Ana in Lisbon",
    before: "Here's an easy Saturday, nothing rushed.",
    block: lines(
      "root = Stack([t, c, b])",
      't = Timeline([Step("09:00", "Breakfast at Dear Breakfast", "Book ahead, it fills by 9:30"), Step("11:00", "Tram 28 to Graça"), Step("13:30", "Lunch at Prado"), Step("16:00", "Miradouro da Senhora do Monte", "Best light after four"), Step("20:00", "Dinner at Cervejaria Ramiro")])',
      'c = Checklist("To sort first", ["Book Dear Breakfast", "Book Prado for two", "Charge the camera"])',
      'b = Buttons([Button("Book both"), Button("Swap lunch")])',
    ),
  },
  events: {
    prompt: "What's on around the Bay this weekend?",
    before: "found a good spread, Jack. mostly free stuff, and a couple of paid nights if you want one.",
    block: lines(
      "root = Stack([a, b, l])",
      'a = Table([["Sat 24", "What", "Where", "Cost"], ["11am-3:30pm", "Leap Sandcastle Classic, 100+ teams building sand sculptures, DJ, food trucks", "Ocean Beach, near Sloat", "Free"], ["12-5pm", "Diwali street fair, artisan market, food, live performances", "Fremont, Central Park", "Free"], ["12:20-3:20pm", "Docent-led contemplative hike, Jasper Ridge preserve, carpool from campus", "Stanford campus meeting point", "Free, book ahead"], ["5-9pm", "Lit Crawl, world\'s biggest free pop-up lit night in bars and galleries", "Mission District, six venues", "Free"], ["8pm", "Terrie Odabi, blues and soul, small jazz room", "Fox Theater, Oakland", "$25"]], "Saturday 24 October")',
      'l = Table([["Next week", "What", "Where"], ["Mon 26", "Library book sale, three floors of paperbacks, cash only", "Main Library, Civic Center"], ["Tue 27", "Open mic, sign up at 6:30 for a five minute slot", "Cafe Revolution, Berkeley"], ["Wed 28", "Night market, forty stalls, dumplings and sweet potato fries", "Fisherman\'s Wharf, Pier 39"], ["Thu 29", "Planetarium late opening, the Orion nebula talk at 8", "Chabot Space Center, Oakland"], ["Fri 30", "Halloween parade, costumes encouraged, marching band", "Castro Street, from 6pm"], ["Sat 31", "Pumpkin carving for kids, supplies provided", "Mission Dolores Park"], ["Sun 1", "Day of the Dead procession, altars and a mariachi band", "Fruitvale Village, Oakland"], ["Mon 2", "Free museum evening, half the galleries open late", "de Young, Golden Gate Park"], ["Tue 3", "Election night watch party with food and a big screen", "The Armory, 14th Street"], ["Wed 4", "Quiet reading hour with live cello", "Booksmith, Haight Street"]], "The week after")',
      'b = Table([["Sun 25", "What", "Where", "Cost"], ["9am", "Farmers market, cheese and bread", "Ferry Building", "Free"], ["10:30am-1pm", "Family bike ride through the park", "Golden Gate Park", "Free"]], "Sunday 25 October")',
    ),
    after: "Want me to pencil any of these in?",
  },
  links: {
    prompt: "Which 2024 Model Y listings are worth a look?",
    before:
      "Four near you, Long Range trims first. The buying guide is at https://example.com/guides/model-y-buying if you want the background. For the language, see [Python](https://en.wikipedia.org/wiki/Python_(programming_language)) or (https://example.com/a_b_(c)).",
    block: SAMPLE_BLOCKS.linkTable,
    after: "Want me to message the sellers?",
  },
  money: {
    prompt: "How's my spending this week?",
    before: "A bit up on last week, mostly Saturday.",
    block: lines(
      "root = Stack([s, c])",
      's = Stats([Stat("Spent", "£412", "+12%"), Stat("Eating out", "£138", "−8%")])',
      'c = Chart("bar", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], [12, 30, 18, 42, 24, 64, 20], "Spend this week, £")',
    ),
  },
  quoteEmail: { prompt: "Show me here", before: "Here it is:", block: SAMPLE_BLOCKS.quoteEmail },
  quoteMessage: { prompt: "Write a text to Ana that I'm running late", before: "Here you go:", block: SAMPLE_BLOCKS.quoteMessage },
  quoteNote: { prompt: "Write up today's run as a note for my journal", before: "Done, here's the note:", block: SAMPLE_BLOCKS.quoteNote },
  quotePost: { prompt: "Draft a LinkedIn post about the Android launch", before: "A first go:", block: SAMPLE_BLOCKS.quotePost },
  headsUp: { prompt: "", before: "", block: SAMPLE_BLOCKS.headsUp },
};

/** A sample reply as its message's text. */
export function replyText(reply: SampleReply): string {
  return [reply.before, fenced(reply.block), reply.after].filter((part) => part !== undefined && part !== "").join("\n");
}
