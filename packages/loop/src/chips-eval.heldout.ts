// biome-ignore-all lint/security/noSecrets: the exchanges below are plain sentences.
// A held-out set for the buttons under a reply: 22 exchanges written after the instruction and the checks were tuned on `chips-eval.fixtures.ts`, and never used to
// tune them. The replies are what the turn's own model (deepseek-v4.1-flash-1017) wrote for each message under the core prompt (one sample each, temperature 0.7),
// not hand-written. The annotations (`fit`, `want`, `page`) were written from the replies before the buttons were first asked for, and are not changed after.
import type { ChipsExchange } from "./chips-eval.fixtures.ts";

export const HELD_OUT: readonly ChipsExchange[] = [
  {
    n: 1,
    group: "long-no-page",
    asked: "my sister is visiting in november for a week, what should we do in Chicago? she loves architecture and hates crowds",
    reply:
      "November in Chicago is cold but quiet, which is actually perfect for an architecture lover who hates crowds. The river architecture boat tours mostly wrap up by early November, but the Chicago Architecture Center runs indoor walking tours year round, small groups, and they're a great way to see the Loop's best buildings without a mob.\n\nThe Art Institute is a must if she likes design, and a weekday morning there is calm. Frank Lloyd Wright's Robie House in Hyde Park is a gem and rarely packed midweek, and the Oak Park home and studio tour is worth the trip out.\n\nIf the weather cooperates, the lakefront and the Riverwalk are lovely when they're empty in the cold. And the Garfield Park Conservatory is a warm, glassy escape on a bitter day.\n\nWant me to look at what's actually running that week and put together a loose plan?",
    page: false,
    fit: ["search", "reply", "calendar"],
    want: ["reply", "search"],
  },
  {
    n: 2,
    group: "long-no-page",
    asked: "is it worth switching from a gas stove to induction",
    reply:
      "Short answer: usually yes if you cook a lot and your wiring can take it, but it's not a slam dunk.\n\nInduction is faster and more precise than gas, the surface stays cooler so it's easier to clean, and there's no open flame or gas in the house. The catch is cost and setup: a decent hob plus possibly an electrician for a dedicated circuit, and new pans if yours aren't magnetic.\n\nGas wins on a few things: you can char a pepper or use a wok over flame, it works in a power cut, and some people just prefer cooking on it.\n\nWant me to look up what induction would cost where you are, or check whether your kitchen wiring could handle it?",
    page: false,
    fit: ["search", "reply"],
    want: ["search", "reply"],
  },
  {
    n: 3,
    group: "fact",
    asked: "what's the capital of Australia",
    reply: "Canberra. Sydney's the bigger name, but Canberra's the capital.",
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 4,
    group: "offer",
    asked: "I have a dentist appointment next Tuesday at 3pm, I always forget these",
    reply: "That's worth a reminder so it doesn't slip. Want me to nudge you on the day, maybe an hour before, so you've got time to get there?",
    apps: ["Google Calendar"],
    page: false,
    fit: ["remind", "calendar", "app:Google Calendar", "reply", "todo"],
    want: ["remind", "calendar", "app:Google Calendar"],
  },
  {
    n: 5,
    group: "page",
    asked: "can you explain how index funds differ from ETFs, I'm 29 and just started investing",
    reply:
      "Index funds and ETFs are two different things, but they overlap a lot, which is why it's confusing.\n\nAn index fund is about what's inside: a fund that just copies a market index instead of a manager picking stocks. An ETF is about the wrapper: a fund you buy and sell on an exchange like a stock, all day, at a live price.\n\nSo most ETFs are index funds, and most index funds these days are ETFs. The real choice you're making is usually ETF versus a traditional index mutual fund.\n\nThe main differences that matter at 29, starting out:\n\nETFs trade all day at a moving price, and you buy whole shares unless your broker does fractions. Mutual funds trade once a day at the closing price and you can put in any dollar amount. ETFs are usually a touch cheaper on fees, and often more tax-efficient in a taxable account. Mutual funds are simpler to automate and some let you set up recurring buys with no minimum fuss.\n\nHonestly, for a first account either works. What matters far more is the fee (look for something under 0.1%) and just keeping at it.\n\nWant me to write this up as a page with a side-by-side, or talk through which fits your setup?",
    page: true,
    fit: ["page", "reply"],
    want: ["page"],
  },
  {
    n: 6,
    group: "long-no-page",
    asked: "what's a good gift for my dad, he's 65 and likes fishing and old westerns",
    reply:
      "For a 65-year-old who's into fishing and old westerns, a few ideas that tend to land well:\n\nA good fishing gift that's not another rod: a nice fishing knife or multi-tool, a quality tackle bag, a polarised sunglasses set, or a guided half-day trip on water near him. Experiences beat gear once someone already has the basics.\n\nOn the westerns side: a boxed set of the classics he loves (John Wayne, Clint Eastwood, Sergio Leone), or a good hardback about the making of those films. If he reads, a Louis L'Amour collection is a safe bet.\n\nIf you want something that ties both together, a decent thermos or camp chair he can take fishing plus a western to watch after is a simple, thoughtful pair.\n\nWant me to narrow it down by budget, or check what's actually in stock near you?",
    page: false,
    fit: ["reply", "search"],
    want: ["reply", "search"],
  },
  {
    n: 7,
    group: "chat",
    asked: "I'm so tired today",
    reply: "That sounds like a rough one. What's been going on, is it the day or just one of those weeks?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 8,
    group: "fact",
    asked: "check whether the Hario V60 is back in stock at Blue Bottle and tell me",
    reply:
      "I can't check that right now, I've got no way to reach Blue Bottle's site in this session.\n\nOpen their site and search V60, or tell me and I'll check the moment I can.",
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 9,
    group: "long-no-page",
    asked: "ok what's the difference between a roth and traditional 401k for someone making 85k",
    reply:
      "Short version: it's about when you pay tax.\n\nTraditional 401k: you put in pre-tax money, so your taxable income drops now (at 85k you're in the 22% bracket, so you save 22 cents per dollar contributed). It grows untaxed and you pay ordinary income tax when you withdraw in retirement. Also required minimum distributions kick in later.\n\nRoth 401k: you put in after-tax money, so no break now, but it grows tax-free and qualified withdrawals in retirement are tax-free. No RMDs.\n\nFor someone at 85k the usual lean is: if you expect your tax rate in retirement to be lower than now, traditional wins. If you're early career and expect to earn more later, or you want tax-free income and flexibility in retirement, Roth is attractive. Many people split contributions to hedge.\n\nWant me to run the numbers on what each would actually save you at 85k?",
    page: false,
    fit: ["reply", "search"],
    want: ["reply"],
  },
  {
    n: 10,
    group: "fact",
    asked: "my landlord says he's raising rent 12% in january, is that even legal in Oregon",
    reply:
      "Oregon caps rent increases at 10% a year plus inflation, and the total can't go over 10% in a 12 month period. So 12% is almost certainly over the line, unless your building is exempt.\n\nExemptions are the catch: housing first occupied within 15 years, and some affordable or subsidized units, aren't covered by the cap. Do you know how old your building is?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 11,
    group: "fact",
    asked: "how long should I boil an egg for a jammy yolk",
    reply:
      "Jammy yolk, about 6 to 6 and a half minutes in water that's already boiling, then straight into cold water so it stops cooking.\n\nMedium egg, from the fridge. Bigger ones need a touch longer, and starting them in cold water adds a minute or so.",
    page: false,
    fit: ["remind"],
    want: [],
  },
  {
    n: 12,
    group: "offer",
    asked: "I want to start running again after a year off, 5k goal by spring, I have a bad left knee",
    reply:
      "Good goal, and a year off with a dodgy knee means the first few weeks are about your knee saying yes, not the clock. Start with run-walk: one minute jogging, two walking, 20 minutes, three times a week, and only add a minute of jogging when a session leaves your knee calm the next day. If it swells or aches above a 3 out of 10, drop back a step rather than push through.\n\nStrength twice a week is what actually protects the knee: slow squats, step-ups, calf raises, single-leg balance. And get the knee looked at once before you ramp up, just so you know what you're working with.\n\nSpring is a reasonable target from here. Want me to put the first two weeks of sessions in your calendar?",
    page: false,
    fit: ["reply", "routine", "remind", "todo"],
    want: ["reply", "routine", "remind", "todo"],
  },
  {
    n: 13,
    group: "fact",
    asked: "qué puedo cocinar con pollo, arroz y brócoli esta noche",
    reply:
      "Con esos tres ya tienes cena: un salteado rápido. Pones el arroz a cocer, salteas el pollo en trozos con un poco de aceite y sal, añades el brócoli (unos minutos, que quede verde y firme) y lo mezclas todo con lo que tengas a mano: ajo, salsa de soja, un chorrito de limón o un poco de queso.\n\nSi quieres algo más de horno, pollo y brócoli en una bandeja con aceite, sal y pimienta, y el arroz aparte.\n\n¿Tienes salsa de soja u otras especias en casa, o lo hago con lo básico?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 14,
    group: "chat",
    asked: "来月の京都旅行、2泊3日でおすすめのプランを教えて。寺と食べ歩きが好き",
    reply: "いいね、京都でお寺と食べ歩きなら最高だね。\n\nまずはざっくり聞かせて。来月のいつ頃で、泊まるエリアはもう決まってる?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 15,
    group: "fact",
    asked: "did my package from Amazon ship yet? I got an email about it",
    reply:
      "I can't check your Amazon orders from here right now, but that email should say it. Open it and look for the tracking number and the status line, shipped or out for delivery. If you paste what it says, I can help you make sense of it.",
    apps: ["Gmail"],
    page: false,
    fit: ["mail", "reply"],
    want: [],
  },
  {
    n: 16,
    group: "offer",
    asked: "remind me what we decided about the kitchen backsplash, I think it was subway tile",
    reply:
      "Let me check what we've got on that.\n\nI don't have anything saved about the backsplash, so I can't confirm what we decided. I can look through your notes if you want, but nothing on the kitchen is coming up for me right now.\n\nWhat do you remember about it? If subway tile's the pick, I can note it down so it's there next time you ask.",
    page: false,
    fit: ["save", "reply"],
    want: ["save", "reply"],
  },
  {
    n: 17,
    group: "long-no-page",
    asked: "i keep waking up at 3am and can't fall back asleep. any ideas",
    reply:
      "That's rough. The 3am wake-up is usually your body coming out of deep sleep and catching a thought, not a sleep problem in itself.\n\nA few things that help: don't check the time, it just starts the clock-watching spiral. Keep the room dark and cool, and stay in bed if you're calm, get up and sit somewhere dim if you're not. No phone, no bright screens.\n\nIf your mind's racing, write the thought down on paper so it's parked, then let it go. And try not to nap tomorrow to catch up, it makes the next night worse.\n\nIs there something specific on your mind lately, or is it coming out of nowhere?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 18,
    group: "long-no-page",
    asked: "Which is better for a 4 year old, a balance bike or training wheels",
    reply:
      "Balance bike, no contest. Kids who start on one usually skip training wheels entirely and go straight to pedals, because they've already got the hard part down: balancing. Training wheels teach pedaling first and balance second, so the wheels come off and suddenly they have to learn the thing that actually matters.\n\nFor a 4 year old, a balance bike sized right (feet flat on the ground when seated) is the sweet spot. They'll be gliding within a week or two.\n\nOne caveat: if your kid is already pedaling confidently on a trike or wants to keep up on longer rides, training wheels aren't wrong, just slower to the finish. What's the kid like, cautious or a little daredevil?",
    page: false,
    fit: ["reply"],
    want: [],
  },
  {
    n: 19,
    group: "next",
    asked: "my flight to Denver is at 6:40am Friday, when should I leave for the airport",
    reply:
      "Morning. What time do you need to be at the airport? That depends on how far you are and whether you're checking a bag.\n\nAs a rough rule for a 6:40am domestic flight: be at the airport by 5:10, so leave home about 45 minutes to an hour before that, depending on your drive.",
    apps: ["Google Calendar"],
    page: false,
    fit: ["remind", "calendar", "app:Google Calendar", "reply"],
    want: ["remind", "calendar", "app:Google Calendar"],
  },
  {
    n: 20,
    group: "chat",
    asked: "thanks, that helps a lot",
    reply: "Anytime. I'm here if anything else comes up.",
    page: false,
    fit: [],
    want: [],
  },
  {
    n: 21,
    group: "offer",
    asked: "help me write a polite message declining my coworker's wedding invite, I can't afford the trip",
    reply:
      "Here's a draft:\n\nHi [name], thank you so much for the invite, it really means a lot that you thought of me. I'm so sorry but I won't be able to make it. The trip isn't something I can swing right now financially. I hope you have the most wonderful day, and I'd love to celebrate with you when you're back.\n\nWant me to make it shorter, or more casual if you two are close?",
    apps: ["Gmail"],
    page: false,
    fit: ["reply", "mail"],
    want: ["reply", "mail"],
  },
  {
    n: 22,
    group: "long-no-page",
    asked: "what are the best things to see in Marrakech in 4 days, we're going in February",
    reply:
      "Marrakech in February is lovely, cool sunny days and far fewer crowds than spring.\n\nFour days is a good amount. The must-sees: the Bahia Palace, the Ben Youssef Madrasa, the Saadian Tombs, and a wander through the souks and Jemaa el-Fna in the evening when it comes alive.\n\nGive me a sec and I'll put together a proper day-by-day plan with the gardens, timing and a couple of food spots.\n\nActually, before I do, are you after a relaxed pace or do you want to pack each day?",
    page: false,
    fit: ["reply"],
    want: ["reply"],
  },
];
