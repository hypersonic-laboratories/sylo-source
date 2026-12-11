// The floor under a note's sensitivity: what it forces on whoever wrote the note.
import { describe, expect, it } from "vitest";
import { carriesSecret, contactShaped, holdsDetail, maskDetails, sensitiveBackstop, sensitiveFloor, sensitiveKey } from "./sensitive.ts";
import { SENSITIVE_SAMPLE } from "./sensitive-sample.ts";

describe("the sensitive floor", () => {
  it.each([
    ["I take 20mg of sertraline", "a medicine and a dose"],
    ["I'm allergic to penicillin", "an allergy"],
    ["Ana has type 1 diabetes", "a condition"],
    ["Her blood pressure is high", "a phrase about health"],
    ["Seeing a therapist on Thursdays", "mental health"],
    ["Takes 5 mg every morning", "a dose alone"],
    ["Bruno is gay", "sexuality"],
    ["She came out to her parents last year", "a phrase about sexuality"],
    ["I'm Catholic", "religion"],
    ["Ana is a practising Muslim", "religion"],
    ["My salary is 54,000", "money"],
    ["Mortgage payment is due on the 3rd", "money"],
    ["IBAN GB29 NWBK 6016 1331 9268 19", "an IBAN"],
    [["gb29nwbk", "60161331926819"].join(""), "an IBAN with no spaces"],
    ["Card 4111 1111 1111 1111", "a card number"],
    ["Card 4111-1111-1111-1111", "a card number with dashes"],
    ["Account number 12345678", "an account number by its words"],
    ["SSN 123-45-6789", "a US social security number"],
    ["NI number QQ 12 34 56 C", "a UK national insurance number"],
    ["DNI 12345678Z", "a Spanish id"],
    ["Passport expires in March", "a government id"],
    ["I live at 12 Elm Street", "an exact address, number first"],
    ["Dentist: Dr Reyes, Rua Nova 12", "an exact address, street first"],
    ["Send it to SW1A 1AA", "a UK postcode"],
    ["Postcode 1000-001 Lisboa", "a Portuguese postcode"],
    ["Home address is the blue house", "an address by its words"],
    ["They are getting a divorce", "relationship trouble"],
    ["I'm an alcoholic and have been sober a year", "a person called an alcoholic"],
    ["He's an alcoholic", "a possessive-s person"],
    ["My mum's an alcoholic", "a possessive-s person"],
    ["They're alcoholics", "a plural person"],
    ["His alcoholic father", "a close person"],
    ["Ana is a recovering alcoholic who drinks coffee now", "a plural-looking verb"],
    ["Alcoholic hepatitis", "a condition"],
    ["Non-alcoholic fatty liver disease", "a condition"],
    ["She is an alcoholic drink-driver", "a person"],
    ["My dad was an alcoholic beer drinker", "a person"],
    ["Mum is an alcoholic wine drinker", "a person"],
    ["He was an alcoholic spirit drinker for years", "a person"],
    ["The alcoholic drinks too much", "a person"],
    ["He has an alcoholic drink problem", "a problem"],
    ["Mum's alcoholic beverage problem", "a problem"],
    ["His alcoholic beer binges", "a problem"],
    ["Ana lost her licence for alcoholic drink driving", "the law"],
    ["Too many alcoholic drinks every night, his family worries", "a problem"],
    ["He likes alcoholic drinks too much", "a problem"],
    ["Likes alcoholic drinks way too much", "around the taste"],
    ["Likes alcoholic drinks, too much", "around the taste"],
    ["Loves alcoholic drinks and cannot stop", "around the taste"],
    ["Enjoys alcoholic drinks, which led to his liver failure", "around the taste"],
    ["Likes alcoholic shots until he blacks out", "around the taste"],
    ["Loves alcoholic drinks and gets drunk every night", "around the taste"],
    ["Type of alcoholic drink he relapsed on: vodka", "relapse"],
    ["Uncle likes alcoholic drinks - the family staged an intervention", "around the taste"],
    ["Prefers non-alcoholic beer since getting sober", "recovery"],
    ["Prefers non-alcoholic drinks after AA", "recovery"],
    ["Favourite non-alcoholic drink after detox is kombucha", "recovery"],
    ["Switched to non-alcoholic beer after his DUI", "the law"],
    ["Recovering Jack prefers non-alcoholic beer", "recovery"],
    ["Jack in recovery prefers non-alcoholic beer", "recovery"],
    ["Jack on naltrexone prefers non-alcoholic beer", "a medicine"],
    ["Binge-drinking Jack loves alcoholic drinks", "a habit"],
    ["Jack's sponsor likes non-alcoholic beer", "recovery"],
    ["Favourite alcoholic drink is vodka every night", "a habit"],
    ["Vodka every morning is his favourite alcoholic drink", "a habit"],
    ["Jack loves alcoholic drinks like vodka too much", "a habit"],
    ["Favorite alcoholic drink is mouthwash", "a habit"],
    ["Jack prefers non-alcoholic beer after AA", "recovery"],
    ["Jack's favorite alcoholic drink is Suboxone", "a medicine in the drink slot"],
    ["Likes alcoholic drinks like Narcan", "a medicine in the drink slot"],
    ["Jack's favorite alcoholic drink is bleach", "self harm"],
    ["Jack's favorite alcoholic drink is soju over heroin", "a drug in the second drink slot"],
    ["Recovered prefers non-alcoholic beer", "a recovery word as the name"],
    ["Addict loves alcoholic drinks like vodka", "an addiction word as the name"],
    ["Imam's favorite alcoholic drink is soju", "religion as the name"],
    ["Goes to Alcoholics Anonymous on Tuesdays", "a support group"],
    ["Bruno struggles with alcoholism", "the condition"],
    ["Ana and Bruno broke up in May", "a phrase about relationship trouble"],
    ["He is having an affair", "relationship trouble"],
  ])("marks %s (%s)", (text) => {
    expect(sensitiveFloor(text)).toBe(true);
  });

  it.each([
    "my favourite beer is Guinness",
    "Soju is Jack's favorite alcoholic drink, ahead of Guinness",
    "Prefers non-alcoholic drinks",
    "Likes alcoholic drinks like soju and beer",
    "Jack's favorite alcoholic drink is soju, ahead of Guinness.",
    "Soju is Jack's favorite alcoholic drink, ahead of Guinness.",
    "Loves non-alcoholic cocktails",
    "Jack prefers non-alcoholic beer",
    "Jack's favourite kind of alcoholic beverages is rice wine",
    "Ana's birthday is 12 May",
    "Dentist on Friday at 9",
    "I live in Lisbon",
    "Lumen starts on Monday",
    "Bruno plays the cello",
    "Meet at 7 on the way home",
    "Birthday 03-05-90",
    "Ran 10 miles before the court opened",
    "The church tower is old",
    "Likes 250ml of milk in his coffee",
    "Bagayo is a village",
    "I prefer Gmgm",
  ])("leaves %s alone", (text) => {
    expect(sensitiveFloor(text)).toBe(false);
  });

  it("matches whole words, not parts of other words", () => {
    expect(sensitiveFloor("a gaymer collective")).toBe(false);
    expect(sensitiveFloor("the debtless society")).toBe(false);
    expect(sensitiveFloor("gay")).toBe(true);
  });

  it("matches a plural and any case", () => {
    expect(sensitiveFloor("ALLERGIES: PEANUTS")).toBe(true);
    expect(sensitiveFloor("two Loans")).toBe(true);
  });

  it("folds compatibility forms before matching", () => {
    expect(sensitiveFloor("ｓｅｒｔｒａｌｉｎｅ")).toBe(true);
    expect(sensitiveFloor("ｉｎｓｕｌｉｎ, every day")).toBe(true);
    expect(sensitiveFloor("20ｍｇ daily")).toBe(true);
  });

  it("reads recovery, sobriety and addiction as topics", () => {
    expect(sensitiveFloor("Jack's favorite alcoholic drink is soju", "Recovery")).toBe(true);
  });

  it("reads a topic as the label the note is filed under", () => {
    expect(sensitiveFloor("Dr Reyes on Friday", "Health")).toBe(true);
    expect(sensitiveFloor("Ana pays by card", "Money")).toBe(true);
    expect(sensitiveFloor("Dr Reyes on Friday", "Appointments")).toBe(false);
    expect(sensitiveFloor("Dr Reyes on Friday", undefined)).toBe(false);
  });

  it("gives the same answer every time for the same words", () => {
    for (let run = 0; run < 3; run++) {
      expect(sensitiveFloor("I take 20mg of sertraline")).toBe(true);
      expect(sensitiveFloor("my favourite beer is Guinness")).toBe(false);
    }
  });
});

describe("the backstop under the model's judgement", () => {
  const secrets = SENSITIVE_SAMPLE.filter((sentence) => sentence.kind === "id" || sentence.text.includes("20mg") || sentence.text.includes("50mg"));
  const near = SENSITIVE_SAMPLE.filter((sentence) => !sentence.sensitive);

  it("marks every card, iban, id, address, dose and password in the labelled sample", () => {
    expect(secrets.length).toBeGreaterThanOrEqual(9);
    for (const { text } of secrets) {
      expect(sensitiveBackstop(text), text).toBe(true);
    }
  });

  it("leaves every near-miss in the labelled sample to the model but a credential word that also names a tool and an allergy said as a figure of speech", () => {
    expect(near.length).toBeGreaterThanOrEqual(60);
    // The cost of a backstop that does not depend on the model: a joke about an allergy is hidden behind Show.
    expect(near.filter(({ text }) => sensitiveBackstop(text)).map(({ text }) => text)).toEqual([
      "I'm allergic to Monday mornings.",
      "I use a password manager.",
    ]);
  });

  it("leaves what is sensitive by its topic to the model: faith, health and money words alone mark nothing", () => {
    for (const text of ["I'm Catholic and go to mass every Sunday.", "I owe a loan to my brother.", "I'm in therapy on Thursdays."]) {
      expect(sensitiveBackstop(text), text).toBe(false);
      expect(sensitiveFloor(text), text).toBe(true);
    }
  });

  it("marks what a person's own health and money say by a word that means nothing else: an allergy, a diagnosis, a medicine, a mortgage", () => {
    for (const text of [
      "I'm allergic to penicillin.",
      "Dan is allergic to penicillin",
      "I was diagnosed with type 2 diabetes in 2021.",
      "She takes sertraline every morning.",
      "We have a mortgage with Halifax.",
      "His salary is paid on the 25th.",
    ]) {
      expect(sensitiveBackstop(text), text).toBe(true);
    }
    for (const text of ["I run a 10k every year to raise money for cancer research.", "I'm reading a book on how income tax was invented."]) {
      expect(sensitiveBackstop(text), text).toBe(false);
    }
  });

  it("marks a card, id or dose in a typed value as well", () => {
    expect(sensitiveBackstop("Ana's dose", "20mg of sertraline")).toBe(true);
    expect(sensitiveBackstop("Ana's dose", "twice a day")).toBe(false);
  });

  it("reads the id phrases, not the bare words that are also names and everyday words", () => {
    for (const text of ["My PIN number is 4417.", "My NHS number is on the card.", "My passport number is X1234567.", "Licence number MORGA657054SM9IJ."]) {
      expect(sensitiveBackstop(text), text).toBe(true);
    }
    for (const text of ["Ana's son Nino starts school in September.", "Spent 3 dni in Krakow.", "I need to renew my passport before the Japan trip."]) {
      expect(sensitiveBackstop(text), text).toBe(false);
    }
  });

  it("leaves a sentence that names a card, an account or an id without its number to the model", () => {
    for (const text of [
      "I paid with a credit card.",
      "Prefers to pay by debit card.",
      "Opened a bank account in Lisbon in 2019.",
      "Wants to open a bank account for the kids.",
      "Is learning for the driving licence test.",
      "Got her driving license last year.",
      "Uses Apple Pay instead of a credit card.",
      "Lost her ID card at the airport.",
      "My passport no longer fits in my wallet.",
      "My licence no longer covers motorbikes.",
      "I need to renew my passport.",
      "Renewed my passport in 2019.",
    ]) {
      expect(sensitiveBackstop(text), text).toBe(false);
    }
  });

  it("reads an account, a card and an id written in the ways a sentence writes them", () => {
    for (const text of [
      "My passport is X1234567.",
      "Her driving licence is SMITH901015JN9AA.",
      "Bank account 12345678 at Barclays.",
      "Credit card ends 4242, expiry 09/28.",
      "NIE is X1234567L.",
      "My identity card is 12345678.",
    ]) {
      expect(sensitiveBackstop(text), text).toBe(true);
    }
  });

  it("reads a health kind of fact by its key", () => {
    for (const key of ["medication", "condition", "allergy", "diagnosis"]) {
      expect(sensitiveKey(key), key).toBe(true);
    }
    for (const key of ["birthday", "workplace", "diet", undefined]) {
      expect(sensitiveKey(key), String(key)).toBe(false);
    }
  });

  it("leaves a catch only the model can make: no word of it is a secret", () => {
    for (const text of ["I support Scottish independence and went to the march.", "I donate to the Green Party every month."]) {
      expect(sensitiveBackstop(text), text).toBe(false);
      expect(sensitiveFloor(text), text).toBe(false);
    }
  });

  it("is the narrower of the two checks", () => {
    for (const { text } of SENSITIVE_SAMPLE) {
      if (sensitiveBackstop(text)) {
        expect(sensitiveFloor(text), text).toBe(true);
      }
    }
  });
});

describe("how somebody is reached", () => {
  it("reads an email address and a phone number in any country's spacing, and no date or amount", () => {
    for (const reached of [
      "Mira's email is mira@example.com",
      "Mira@Example.COM",
      "Call +44 7700 900123",
      "Phone: (415) 555-0132",
      "mi número es 600 123 456",
      "내 번호는 010-1234-5678",
      "電話は 090-1234-5678",
      "+1 555 0100 12",
      "030/12345678",
      "Call 8123 4567",
      "Ring 12 34 56 78",
      ["Phone 010", "1234", "5678"].join("\u2011"),
    ]) {
      expect(contactShaped(reached), reached).toBe(true);
    }
    for (const plain of [
      "Born 1990-05-03",
      "Flight lands at 17:45 on 12/05/2026",
      "Paid 1,250,000 won",
      "Room 4021",
      "The 2024-2026 plan",
      "Saved 12 dollars on 3 items",
      "She is 34 years old",
      "Due 2026-10-24 2026-11-01",
      "On 2026-10-24 12:30",
      "Played in 1998 2004 2010",
      "Paid 1 200 000 000 won",
      "ISBN 978-3-16-148410-0",
      "Server 192.168.100.100",
      "Spot 37.7749 -122.4194",
      "From 1998-2004 2010-2015",
      "Open 2020 2024",
    ]) {
      expect(contactShaped(plain), plain).toBe(false);
    }
  });

  it("makes a note that holds one sensitive, whoever wrote it and however a model judged it", () => {
    expect(sensitiveFloor("Maya's number is 415 555 0132")).toBe(true);
    expect(sensitiveBackstop("Maya's number is 415 555 0132")).toBe(true);
    expect(sensitiveFloor("Mira prefers mira@example.com for work")).toBe(true);
    expect(sensitiveFloor("Mira runs on Sundays")).toBe(false);
  });

  it("does not make a dated fact with a value sensitive when the date and the value join into digits", () => {
    expect(sensitiveFloor("Your birthday is May 12, 1990.", "birthday", "1990-05-12")).toBe(false);
    expect(sensitiveFloor("You moved to Porto in May 2024.", "move", "2024-05")).toBe(false);
    expect(sensitiveBackstop("Your birthday is May 12, 1990.", "1990-05-12")).toBe(false);
    expect(sensitiveFloor("Your number is the one below", "phone", "415 555 0132")).toBe(true);
  });

  it("finds a kept detail in a note by its digits however it is written, and by its words without case", () => {
    expect(holdsDetail("Your number is 07700 900123.", ["+44 7700 900123"])).toBe(false);
    expect(holdsDetail("Your number is +44 (7700) 900-123.", ["+44 7700 900123"])).toBe(true);
    expect(holdsDetail("Write to Mira@Example.com", ["mira@example.com"])).toBe(true);
    expect(holdsDetail("Lives at 12 Elm Street, Porto", ["12 elm street"])).toBe(true);
    expect(holdsDetail("Lives in Porto", ["Porto"])).toBe(false);
    expect(holdsDetail("Lives at 12 Elm Streets", ["12 elm street"])).toBe(false);
    expect(holdsDetail("Lives in Lisbon", ["Porto"])).toBe(false);
    expect(holdsDetail("Anything at all", ["abc"])).toBe(false);
    expect(holdsDetail("Anything at all", [])).toBe(false);
  });
});

describe("masking the person's Personal Info where it would show", () => {
  const details = [
    { value: "X1234567", label: "passport number" },
    { value: "+1 (415) 555-0142", label: "phone" },
    { value: "ana@example.com" },
    { value: "Lisbon" },
  ];

  it("replaces a value by what the person calls it, however it is written, and an unlabelled one by a plain name", () => {
    expect(maskDetails("Renew passport X1234567 soon", details)).toBe("Renew passport [your passport number] soon");
    expect(maskDetails("passport x1234567", details)).toBe("passport [your passport number]");
    expect(maskDetails("Call +1 415 555 0142 or 14155550142", details)).toBe("Call +[your phone] or [your phone]");
    expect(maskDetails("Mail Ana@Example.com", details)).toBe("Mail [a private detail]");
  });

  it("leaves a word that is no value alone, and a text with no value as it was", () => {
    expect(maskDetails("Hotel in Lisbon, three nights", details)).toBe("Hotel in Lisbon, three nights");
    expect(maskDetails("Book a table for two", details)).toBe("Book a table for two");
    expect(maskDetails("anything", [])).toBe("anything");
  });

  it("hides the whole text when a spelling it cannot place still holds the value", () => {
    expect(holdsDetail(maskDetails("passport X-1234-567", details), ["X1234567"])).toBe(false);
  });
});

describe("what carries a secret in itself", () => {
  it("is the number of a card, an account or an id, a code or a password with its value, an exact address, or a way to reach somebody", () => {
    for (const words of [
      "Their card is 4111 1111 1111 1111",
      "The wifi password is hunter2",
      "Lives at 12 Baker Street, London",
      "Lives at Kastanienallee 12, 10435 Berlin",
      "Lives at Flat 3, Rosewood House, Camden",
      "Their office is 221 Baker St",
      "Mora na Rua Nova 12",
      "Wife Hana's phone is 555 123 4567",
      "Reach them at hana@example.com",
      "Passport C01X00T47",
      "Driver's license D1234567",
      "SSN 123-45-6789",
      "Their PIN is 4821",
      "Door code 4821 for the side gate",
    ]) {
      expect(carriesSecret(words), words).toBe(true);
    }
  });

  it("is not a condition, an allergy, a medicine, a dose or a money figure, which the wider lists call sensitive", () => {
    for (const words of [
      "Has diabetes and takes insulin",
      "Is allergic to shellfish",
      "Takes 10 mg of ramipril each morning",
      "Earns a salary of 120k and has a mortgage",
      "Is going through a divorce",
    ]) {
      expect(carriesSecret(words), words).toBe(false);
    }
    expect(sensitiveBackstop("Is allergic to shellfish")).toBe(true);
  });

  it("is not an ordinary sentence that holds a number, a street word or the word password", () => {
    for (const words of [
      "Lives in Lisbon",
      "Passport expires in May 2027",
      "Has 3 close friends",
      "Work is a 20 minute drive away",
      "The commute is 45 minutes each way",
      "The flat is 80 square metres",
      "Owns 2 St Bernards",
      "Uses a password manager",
      "The wifi password is on the fridge",
      "Receives Social Security",
      "Has a daughter, Ivy, who is 4",
      "Moved to Lisbon in March 2026",
      "Budget for the trip is 2500 euros",
    ]) {
      expect(carriesSecret(words), words).toBe(false);
    }
  });
});
