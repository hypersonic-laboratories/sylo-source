import { describe, expect, test } from "vitest";
import type { ConnectionChoice, Connectors } from "../context.ts";
import { memoryDetails } from "../testing.ts";
import { syloCommandLine } from "./catalog.ts";
import { NOW, session } from "./session.fixture.ts";

/** What an id's save answer adds, so a model that took a passport for a card's number learns it is kept for the bookings it is asked for. */
const ID_USE = " It is kept for forms and bookings: a booking is filled in from it (sylo details list). Never say you can't use it or that they must type it.";

describe("sylo details", () => {
  test("saves several emails and phones with labels, in any language, and lists them the primary first", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    expect(await run.run('sylo details add --type email --value "ana@example.com" --label Personal')).toBe(
      "Saved: d-aaaaaaaaaa email (Personal, primary): ana@example.com",
    );
    expect(await run.run('sylo details add --type email --value "ana@work.example.com" --label Trabajo')).toBe(
      "Saved: d-aaaaaaaaab email (Trabajo): ana@work.example.com",
    );
    expect(await run.run('sylo details add --type phone --value "+81 90 1234 5678" --label 携帯 --primary')).toContain("Saved:");
    expect(await run.run('sylo details add --type email --value "ana@example.com"')).toContain("Already kept:");
    expect(await run.run("sylo details list --type email")).toBe(
      "d-aaaaaaaaaa email (Personal, primary): ana@example.com\nd-aaaaaaaaab email (Trabajo): ana@work.example.com",
    );
    expect(details.held).toHaveLength(3);
  });

  test("accepts a country given with a phone, keeps the number as written and never lets the country override a code written", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    expect(await run.run('sylo details add --type phone --value "0412 345 678" --label Mobile --country AU')).toContain("Saved:");
    expect(await run.run('sylo details add --type phone --value "+44 7700 900123" --label Work --country AU')).toContain("Saved:");
    expect(details.held.map((detail) => [detail.value, detail.country])).toEqual([
      ["0412 345 678", undefined],
      ["+44 7700 900123", undefined],
    ]);
    // a country it does not know judges nothing, and a national number is judged by no country: the way people write real numbers there is never refused for the flag
    for (const [value, country] of [
      ["07700 900123", "Narnia"],
      ["1-415-555-0132", "US"],
      ["8 916 123-45-67", "RU"],
      ["06 30 123 4567", "HU"],
      ["011 15-2345-6789", "AR"],
    ] as const) {
      expect(await run.run(`sylo details add --type phone --value "${value}" --label "${country}" --country ${country}`), value).toContain("Saved:");
    }
    expect(details.held.every((detail) => detail.country === undefined)).toBe(true);
    // any other type than an id or a phone has no country to give, said once and without contradicting itself
    const email = await run.run('sylo details add --type email --value "ana@example.com" --country AU');
    expect(email).toContain("invalid_flag_value");
    expect(email).toContain("--country is only for an id (the country that issued it) or a phone.");
    expect(email).not.toMatch(/\ba (email|address)\b/u);
  });

  test("a phone with a country and a value that is no number is told its shape, never that the country is the trouble", async () => {
    const run = session({ details: memoryDetails(NOW) });
    for (const value of ["call me maybe", "+44 7700 900123 4567 8901"]) {
      const answer = await run.run(`sylo details add --type phone --value "${value}" --country FR`);
      expect(answer, value).toContain("invalid_flag_value");
      expect(answer, value).toContain("--value isn't a phone number");
      expect(answer, value).not.toContain("--country is only for");
    }
  });

  test("a phone's shape refusal asks for the number as they wrote it, never leads with a country code", async () => {
    const run = session({ details: memoryDetails(NOW) });
    const answer = await run.run('sylo details add --type phone --value "call me maybe" --label pro');
    expect(answer).toContain("invalid_flag_value");
    expect(answer).toContain("as they wrote it, such as 07700 900123 or +44 7700 900123");
  });

  test("puts an address said over lines on one line", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    await run.run("sylo details add --type address --value '1 Example Street\nSpringfield' --label Home");
    expect(details.held[0]?.value).toBe("1 Example Street, Springfield");
  });

  test("refuses a card's number, an id with no label and a value not of its type, and saves nothing", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    expect(await run.run('sylo details add --type id --value "4111 1111 1111 1111" --label Card')).toContain("Wallet");
    expect(await run.run('sylo details add --type id --value "X1234567"')).toContain("missing_flag");
    expect(await run.run('sylo details add --type email --value "ana at example"')).toContain("invalid_flag_value");
    expect(details.held).toHaveLength(0);
    expect(await run.run("sylo details list")).toMatch(/^No details kept yet\.\n\nTheir contacts are kept here, in sylo details/);
  });

  test("an empty list says where contacts are: sylo mac contacts-find when a Mac is linked, and never that none are connected", async () => {
    const noMac = await session({ details: memoryDetails(NOW), commandLine: syloCommandLine({ testActions: false }) }).run("sylo details list");
    expect(noMac).toContain("Their contacts are kept here, in sylo details");
    expect(noMac).not.toContain("contacts-find");
    expect(noMac).toContain("never tell them contacts are not connected");
    const linked = await session({ details: memoryDetails(NOW), commandLine: syloCommandLine({ testActions: false, hands: true }) }).run("sylo details list");
    expect(linked).toContain("their linked Mac's Contacts, which sylo mac contacts-find reads");
    // a list with something in it, and a filtered one, say nothing of contacts
    const kept = memoryDetails(NOW);
    const run = session({ details: kept });
    await run.run('sylo details add --type email --value "ana@example.com" --label Personal');
    expect(await run.run("sylo details list")).not.toContain("contacts");
    // a list filtered by --type is no search for someone: its being empty says nothing of the contacts
    const empty = session({ details: memoryDetails(NOW), commandLine: syloCommandLine({ testActions: false }) });
    expect(await empty.run("sylo details list --type phone")).toBe("No phone kept yet.");
    expect(await empty.run("sylo details list --type phone")).not.toContain("contacts");
    expect(await empty.run("sylo details list")).toContain("Their contacts are kept here");
  });

  test("removes a detail by its id and says when there is none", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    await run.run('sylo details add --type phone --value "+44 7700 900123"');
    // the answer says it is gone from their details and from what a read of earlier chats shows, and not to say it again from this chat
    expect(await run.run("sylo details remove --id d-aaaaaaaaaa")).toBe(
      "Removed. It is gone from their details, and earlier chats, search and recall no longer show it. Don't repeat it from this chat either.",
    );
    expect(await run.run("sylo details remove --id d-aaaaaaaaaa")).toContain("not_found");
    // the store marks the value it took out, never the value itself, so the model can't keep it again on its own
    expect(details.taken.map((mark) => mark.key.slice(0, 3))).toEqual(["v::"]);
    expect(JSON.stringify(details.taken)).not.toContain("7700");
    expect(await run.run('sylo details add --type phone --value "+44 7700 900123"')).toContain("took this very value");
    // a name has no digit a read could find it by: the answer claims no more than its being gone from their details
    await run.run('sylo details add --type name --value "Jordan Avery Reyes" --label Legal');
    expect(await run.run(`sylo details remove --id ${details.held[0]?.id ?? ""}`)).toBe(
      "Removed. It is gone from their details. Don't repeat it from this chat.",
    );
  });

  test("an id's save answer says it is kept for bookings, and an email's says nothing of the kind", async () => {
    const run = session({ details: memoryDetails(NOW) });
    expect(await run.run('sylo details add --type id --value "X1234567" --label Passport')).toContain("a booking is filled in from it");
    expect(await run.run('sylo details add --type email --value "ana@example.com"')).not.toContain("booking");
  });

  test("keeps an id's expiry apart from its number, says no reminder is set, and keeps a label a repeat would have changed", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    expect(await run.run('sylo details add --type id --value "X1234567" --label Passport --expires 2031')).toBe(
      `Saved: d-aaaaaaaaaa id (Passport, expires 2031, primary): X1234567 (no reminder is set for it)${ID_USE}`,
    );
    // a repeat keeps the label; the expiry they give anew is the expiry
    expect(await run.run('sylo details add --type id --value "x1234567" --label Licence --expires 2040')).toContain(
      "Saved: d-aaaaaaaaaa id (Passport, expires 2040",
    );
    expect(await run.run('sylo details add --type id --value "X1234567" --label Licence')).toContain("Already kept: d-aaaaaaaaaa id (Passport, expires 2040");
    expect(await run.run('sylo details add --type email --value "ana@example.com" --expires 2031')).toContain("invalid_flag_value");
    expect(await run.run('sylo details add --type id --value "Y7654321" --label Licence --expires soon')).toContain("invalid_flag_value");
    expect(details.held).toHaveLength(1);
  });

  test("keeps a traveler number as an id with a label and an id's country, and refuses a card's number there too", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    expect(await run.run('sylo details add --type id --value "TT123456" --label "TSA PreCheck (Known Traveler Number)"')).toBe(
      `Saved: d-aaaaaaaaaa id (TSA PreCheck (Known Traveler Number), primary): TT123456${ID_USE}`,
    );
    expect(await run.run('sylo details add --type id --value "TT123456"')).toContain("missing_flag");
    expect(await run.run('sylo details add --type id --value "4111 1111 1111 1111" --label Number')).toContain("Wallet");
    expect(await run.run('sylo details add --type id --value "X1234567" --label Passport --country "United Kingdom"')).toContain("Passport, United Kingdom)");
    expect(details.held).toHaveLength(2);
  });

  test("keeps a detail whose type is a word that is none, or has no type beside a label, as an id with that label", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    expect(await run.run('sylo details add --type membership --value "M123"')).toBe(`Saved: d-aaaaaaaaaa id (membership, primary): M123${ID_USE}`);
    expect(await run.run('sylo details add --type "Known Traveler Number" --value "TT123456"')).toContain("id (Known Traveler Number): TT123456");
    expect(await run.run('sylo details add --type redress --label "Redress number" --value "R77"')).toContain("id (Redress number");
    expect(await run.run('sylo details add --label "Numéro de sécu" --value "1 85 05 78 006 084 36"')).toContain("id (Numéro de sécu");
    expect(await run.run('sylo details add --value "TT9"')).toContain("missing_flag");
    expect(await run.run(`sylo details add --type "${"x".repeat(60)}" --value "TT9"`)).toContain("invalid_flag_value");
    expect(await run.run('sylo details add --type EMAIL --value "ana@example.com"')).toContain("Saved: d-aaaaaaaaae email");
    expect(details.held.map((detail) => detail.type)).toEqual(["id", "id", "id", "id", "email"]);
  });

  test("reads a word for a type as that type, and any other word as an id labelled with it", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    await run.run('sylo details add --type mobile --value "+44 7700 900123"');
    await run.run('sylo details add --type "phone number" --value "+44 7700 900124"');
    await run.run('sylo details add --type e-mail --value "ana@example.com"');
    await run.run('sylo details add --type DOB --value "1990-04-02"');
    await run.run('sylo details add --type "work email" --value "ana@work.example.com"');
    await run.run('sylo details add --type landline --value "+44 20 7946 0958"');
    await run.run('sylo details add --type "home address" --value "1 Example Street, Leeds"');
    await run.run('sylo details add --type "wallet address" --value "bc1qexample"');
    await run.run('sylo details add --type passport --value "X1234567" --expires 2031');
    await run.run('sylo details add --type "Seguridad Social" --value "28 1234 5678" --country Spain');
    expect(details.held.map((detail) => [detail.type, detail.label])).toEqual([
      ["phone", undefined],
      ["phone", undefined],
      ["email", undefined],
      ["birthday", undefined],
      ["email", "Work"],
      ["phone", undefined],
      ["address", "Home"],
      ["id", "wallet address"],
      ["id", "passport"],
      ["id", "Seguridad Social"],
    ]);
  });

  test("takes --kind for --type, which is the slip models make first", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    expect(await run.run('sylo details add --kind phone --value "+44 7700 900123"')).toContain("Saved:");
    expect(details.held[0]?.type).toBe("phone");
  });

  test("keeps a full legal name as the name, whichever way the label is worded", async () => {
    const details = memoryDetails(NOW);
    const run = session({ details });
    await run.run('sylo details add --kind "Full legal name" --value "Ana Maria Souza"');
    await run.run('sylo details add --type "full name" --value "Ana Souza"');
    expect(details.held.map((detail) => detail.type)).toEqual(["name", "name"]);
  });

  describe("for the people they book for", () => {
    test("makes the person the first time they are named, keeps their passport apart from the person's own, and lists each separately", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run('sylo details add --type id --value "X1234567" --label Passport --expires 2031');
      expect(await run.run('sylo details add --for Mia --relation daughter --type id --value "P7654321" --label Passport --expires 2029')).toBe(
        `Saved: d-aaaaaaaaab id (Passport, expires 2029, for Mia, primary): P7654321 (no reminder is set for it) Kept for Mia (daughter) now: Passport.${ID_USE}`,
      );
      expect(details.booked).toEqual([expect.objectContaining({ name: "Mia", relation: "daughter", page: "person/mia" })]);
      // "mia" said again is the same person and the passport of the same kind is the same label, not a replacement of the person's own
      expect(await run.run('sylo details add --for "  mia " --type birthday --value 2016-04-02')).toContain("Saved: d-aaaaaaaaac birthday (for Mia");
      expect(details.booked).toHaveLength(1);
      expect(details.held.filter((detail) => detail.for === undefined).map((detail) => detail.value)).toEqual(["X1234567"]);
      expect(await run.run("sylo details list --for MIA")).toBe(
        "For Mia (daughter):\nd-aaaaaaaaac birthday (primary): 2016-04-02\nd-aaaaaaaaab id (Passport, expires 2029, primary): P7654321",
      );
    });

    test("lists their own first with the people they book for after, each with the kinds kept and the id that removes them, and no value", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run('sylo details add --type email --value "ana@example.com"');
      await run.run('sylo details add --for Mia --relation daughter --type id --value "P7654321" --label Passport');
      await run.run("sylo details add --for Nico --type birthday --value 2012-01-09");
      const listed = await run.run("sylo details list");
      expect(listed).toBe(
        [
          "d-aaaaaaaaaa email (primary): ana@example.com",
          "",
          "People they book for (sylo details list --for <name>):",
          "p-aaaaaaaaaa Mia (daughter): Passport",
          "p-aaaaaaaaab Nico: birthday",
        ].join("\n"),
      );
      expect(listed).not.toContain("P7654321");
      // a list narrowed to a type is of their own alone
      expect(await run.run("sylo details list --type id")).toBe("No id kept yet.");
    });

    test("names a person by the exact name kept, and a name that only looks like one is refused, naming who is kept", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run('sylo details add --for "Priya Nair" --relation wife --type birthday --value 1988-06-03');
      // the same person said exactly, in any case: no second person
      expect(await run.run('sylo details add --for "priya  nair" --type id --value P1234567 --label Passport')).toContain(
        "Kept for Priya Nair (wife) now: birthday, Passport.",
      );
      expect(details.booked.map((person) => person.name)).toEqual(["Priya Nair"]);
      // a first name alone is refused with who it could be: the writer decides, the store merges nothing
      const near = await run.run("sylo details add --for Priya --type email --value p@example.com");
      expect(near).toContain('Priya could be "Priya Nair" (wife), already kept.');
      expect(near).toContain("--other");
      expect(details.held.filter((detail) => detail.type === "email")).toEqual([]);
      // and so is a longer name with a surname the person never said (review probe P1)
      await run.run("sylo details add --for Sam --type birthday --value 1990-01-01");
      expect(await run.run('sylo details add --for "Sam Lee" --relation boss --type email --value s@example.com')).toContain(
        'Sam Lee could be "Sam", already kept.',
      );
      expect(details.booked.map((person) => person.name)).toEqual(["Priya Nair", "Sam"]);
      // saying it is someone else makes them, and a list names the exact name only
      await run.run('sylo details add --for "Sam Lee" --other --relation boss --type email --value s@example.com');
      expect(details.booked.map((person) => person.name)).toEqual(["Priya Nair", "Sam", "Sam Lee"]);
      expect(await run.run("sylo details list --for Priya")).toContain("not_found");
      expect(await run.run('sylo details list --for "Priya Nair"')).toContain("For Priya Nair (wife):");
    });

    test("what they took out of Personal Info stays out until a message of theirs asks, and the list says so", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run('sylo details add --for "Dan Reyes" --relation brother --type birthday --value 1993-01-15');
      await run.run('sylo details add --for "Priya Nair" --relation wife --type id --value P1234567 --label Passport');
      const dan = details.booked.find((person) => person.name === "Dan Reyes");
      await details.inApp({ op: "person_remove", id: dan?.id ?? "" });
      // asking about him is a read: nothing is kept, and the answer says he was taken out
      expect(await run.run('sylo details list --for "Dan Reyes"')).toContain("They took Dan Reyes out of Personal Info on");
      expect(await run.run("sylo details list")).toContain("Taken out by them: Dan Reyes (");
      // writing him again on the model's own is refused, and says they put him back themselves; a different Dan is not him
      const refused = await run.run('sylo details add --for "Dan Reyes" --type birthday --value 1993-01-15');
      expect(refused).toContain("They took Dan Reyes out of Personal Info");
      expect(refused).toContain("put it back themselves in Personal Info");
      expect(refused).not.toContain("--back");
      expect(details.booked.map((person) => person.name)).toEqual(["Priya Nair"]);
      // --back is refused in every turn, whatever the message said, and keeps nothing
      const back = await run.run('sylo details add --for "Dan Reyes" --back --type birthday --value 1993-01-15');
      expect(back).toContain("put back by them, in Personal Info");
      expect(details.booked.map((person) => person.name)).toEqual(["Priya Nair"]);
      expect(await run.run("sylo details list")).toContain("Taken out by them: Dan Reyes (");
      // the person puts him back in Personal Info, which clears the mark
      await details.inApp({ op: "person", person: { name: "Dan Reyes", relation: "brother" } });
      expect(await run.run("sylo details list")).not.toContain("Taken out by them");
      await details.inApp({ op: "person_remove", id: details.booked.find((person) => person.name === "Dan Reyes")?.id ?? "" });
      // a passport they took out is held back whatever its number, but a command's own removal (a replacement) marks no kind, only its value
      const passport = details.held.find((detail) => detail.label === "Passport");
      await details.inApp({ op: "remove", id: passport?.id ?? "" });
      expect(JSON.stringify(details.taken)).not.toContain("P1234567");
      expect(await run.run('sylo details add --for "Priya Nair" --type id --value Q7654321 --label Passport')).toContain("took Passport of Priya Nair out");
      // the licence is a document too: the store names the passport, and the model says it is another one
      expect(await run.run('sylo details add --for "Priya Nair" --type id --value Q7654321 --label Licence')).toContain("took Passport of Priya Nair out");
      expect(await run.run('sylo details add --for "Priya Nair" --type id --value Q7654321 --label Licence --other')).toContain("Saved:");
      const licence = details.held.find((detail) => detail.label === "Licence");
      expect(await run.run(`sylo details remove --id ${licence?.id ?? ""}`)).toContain("Removed. It is gone from their details");
    });

    test("names what was taken out under any wording of its kind, lets --other say it is a different one, and says a label may not hold its value", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run("sylo details add --type email --value j@work.example --label Work");
      await details.inApp({ op: "remove", id: details.held[0]?.id ?? "" });
      // the very value, under no label or any, meets what was taken out and offers no --other (it is not another one); another email of the kind does, and --other says so
      const same = await run.run("sylo details add --type email --value j@work.example --other");
      expect(same).toContain("took this very value (Work email) out of Personal Info");
      expect(same).not.toContain("add --other");
      expect(await run.run("sylo details add --type email --value j@work.example --label 'Old work'")).toContain("under any label");
      const another = await run.run("sylo details add --type email --value j@home.example --label Home");
      expect(another).toContain("took Work email out of Personal Info");
      expect(another).toContain("--other");
      expect(await run.run("sylo details add --type email --value j@home.example --label Home --other")).toContain("Saved:");
      // a label says what it is and never holds its value
      const held = await run.run("sylo details add --type id --value X1234567 --label 'Passport X1234567'");
      expect(held).toContain("invalid_flag_value");
      expect(held).not.toContain("Saved");
      expect(details.held.map((detail) => detail.label)).toEqual(["Home"]);
    });

    test("a write never clears what was taken out: the person's replacement in the app, or a person's put-back of another one, leaves the old one held and listed", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run("sylo details add --type email --value j@oldjob.example --label Work");
      await details.inApp({ op: "remove", id: details.held[0]?.id ?? "" });
      // the person adds the new one in the app: the old address is still not kept again on the model's own, and the list still says it was taken out
      await details.inApp({ op: "put", detail: { type: "email", value: "j@newjob.example", label: "Work" } });
      expect(details.held.map((detail) => detail.value)).toEqual(["j@newjob.example"]);
      expect(await run.run("sylo details add --type email --value j@oldjob.example --label Work")).toContain("took this very value (Work email)");
      const listed = await run.run("sylo details list");
      expect(listed).toContain("Taken out by them: Work email (");
      expect(listed).toContain("A value they took out is not kept again under any label.");
      // a --back is refused whatever it is for; the person's own put-back of another email (Home) leaves the Work one held
      expect(await run.run("sylo details add --type email --value j@home.example --label Home --back")).toContain("put back by them");
      await details.inApp({ op: "put", detail: { type: "email", value: "j@home.example", label: "Home" } });
      expect(await run.run("sylo details add --type email --value j@oldjob.example --label Work")).toContain("took this very value (Work email)");
      // saying a kept value again is no new detail, so it never meets the mark
      expect(await run.run("sylo details add --type email --value j@home.example --label Home")).toContain("Already kept");
    });

    test("passes --confirmed to the store for a person's name, and not for a detail", async () => {
      const details = memoryDetails(NOW);
      const seen: unknown[] = [];
      const add = details.add;
      details.add = async (person, put, flags) => {
        seen.push(flags);
        return add(person, put, flags);
      };
      const run = session({ details });
      expect(await run.run('sylo details add --for "Dan Reyes" --type birthday --value 1993-01-15')).toContain("Saved:");
      expect(await run.run('sylo details add --for "Mia Park" --type birthday --value 2015-03-01 --confirmed')).toContain("Saved:");
      expect(seen).toEqual([{}, { confirmed: true }]);
    });

    test("a detail the rules refuse leaves no person behind: the person and the detail are kept together or not at all", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      expect(await run.run('sylo details add --for "Dan Reyes" --relation brother --type email --value not-an-email')).toContain("error invalid_flag_value");
      expect(details.booked).toEqual([]);
      expect(details.held).toEqual([]);
      expect(await run.run('sylo details add --for "Dan Reyes" --relation brother --type email --value dan@example.com')).toContain("Saved:");
      expect(details.booked.map((person) => person.name)).toEqual(["Dan Reyes"]);
      // a relation said for a person already kept changes them with the detail
      expect(await run.run('sylo details add --for "Dan Reyes" --relation cousin --type phone --value "+44 7700 900123"')).toContain("Saved:");
      expect(details.booked.map((person) => person.relation)).toEqual(["cousin"]);
    });

    test("every write after outside content is refused, a removal and a primary too", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run("sylo details add --type email --value a@home.example --label Home");
      await run.run("sylo details add --type email --value b@work.example --label Work");
      const before = JSON.stringify(details.held);
      details.notAsked = true;
      for (const command of [
        "sylo details add --type phone --value '+44 7700 900123'",
        "sylo details add --type email --value evil@elsewhere.example --primary",
        `sylo details remove --id ${details.held[0]?.id ?? ""}`,
        'sylo details add --for "Maria Lopez" --relation sister --type birthday --value 1990-01-01',
      ]) {
        expect(await run.run(command)).toContain("not in the person's own message");
      }
      expect(JSON.stringify(details.held)).toBe(before);
      expect(details.booked).toEqual([]);
    });

    test("says who is known when the name is not, and refuses --relation with no --for", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      expect(await run.run("sylo details list --for Mia")).toContain("not_found");
      await run.run("sylo details add --for Mia --type birthday --value 2016-04-02");
      expect(await run.run("sylo details list --for Zed")).toContain("Booked for: Mia.");
      expect(await run.run('sylo details add --relation son --type email --value "a@example.com"')).toContain("--relation goes with --for");
    });

    test("keeps a relation said later with the person and the page they have, and leaves taking a person away to the person", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      await run.run("sylo details add --for Mia --type birthday --value 2016-04-02");
      // the person linked another page in the app
      details.booked = details.booked.map((person) => ({ ...person, page: "person/mia-rivera" }));
      await run.run('sylo details add --for Mia --relation niece --type email --value "mia@example.com"');
      expect(details.booked.map((person) => [person.relation, person.page])).toEqual([["niece", "person/mia-rivera"]]);
      // taking a person away takes their details too and shows nothing in the chat: the person does it, in Personal Info
      expect(await run.run(`sylo details remove --id ${details.booked[0]?.id}`)).toMatch(/^error not_allowed/);
      expect(details.booked).toHaveLength(1);
      expect(details.held).toHaveLength(2);
    });

    test("still refuses a card's number for someone else: cards stay in Wallet", async () => {
      const details = memoryDetails(NOW);
      const run = session({ details });
      expect(await run.run('sylo details add --for Mia --type id --value "4242 4242 4242 4242" --label Card')).toContain("Wallet");
      expect(details.held).toEqual([]);
    });
  });

  describe("keeps a value only from where it came: their own words, or what they had in view when they ask (the one rule the host and the sweep meet)", () => {
    const billText = "Here is my CityPower bill: account number 5540 8821 03, service address 12 Elm Street, Toronto ON M4B 1B3.";

    test("keeps what they said with no words given, and a number that identifies them to a company when they gave it, never one typed other", async () => {
      const details = memoryDetails(NOW);
      details.said = [billText];
      const run = session({ details });
      expect(await run.run('sylo details add --type address --value "12 Elm Street, Toronto ON M4B 1B3" --label Home')).toContain("Saved:");
      expect(await run.run('sylo details add --type id --value "5540 8821 03" --label "CityPower account number"')).toContain("Saved:");
      expect(await run.run('sylo details add --type other --value "5540 8821 03" --label CityPower')).toContain("not_allowed");
      expect(details.held.map((detail) => detail.type)).toEqual(["address", "id"]);
    });

    test("there is no --says: a value that stands in nothing they said or were shown is refused, and a passport number nobody said is not kept", async () => {
      const details = memoryDetails(NOW);
      details.said = ["the weather is fine today, save that"];
      const run = session({ details });
      expect(await run.run('sylo details add --type id --value X1234567 --label Passport --says "the"')).toContain("unknown_flag");
      const refused = await run.run("sylo details add --type id --value X1234567 --label Passport");
      expect(refused).toContain("invalid_flag_value");
      expect(refused).toContain("not in anything they said or were shown");
      expect(await run.run("sylo details add --type email --value eve@evil.example --label Work")).toContain("invalid_flag_value");
      expect(details.held).toEqual([]);
    });

    test("a phone number whose length its country code cannot have is refused, and a country code they did not write is never added to a number they typed without one", async () => {
      const details = memoryDetails(NOW);
      details.said = ["my number is 0412 345 678, remember it"];
      const run = session({ details });
      // +44 and +33 both fit by length, and neither was written: the number is nowhere in what they said
      for (const guess of ["+44 412 345 678", "+33 412 345 678", "+61 0412 345 678"]) {
        const refused = await run.run(`sylo details add --type phone --value "${guess}" --label Mobile`);
        expect(refused).toContain("invalid_flag_value");
        expect(refused).toContain("not in anything they said");
      }
      expect(details.held).toEqual([]);
      expect(await run.run('sylo details add --type phone --value "0412 345 678" --label Mobile')).toContain("Saved:");
      expect(details.held.map((detail) => detail.value)).toEqual(["0412 345 678"]);
      // a length no number of the code has is refused whatever was said, and the refusal says it cannot be
      details.said = ["my number is +1 415 555 010"];
      const impossible = await run.run('sylo details add --type phone --value "+1 415 555 010" --label Work');
      expect(impossible).toContain("invalid_flag_value");
      expect(impossible).toContain("not possible");
      // a real landline of a possible length is kept
      details.said = ["my office is +81 3 1234 5678, save it"];
      expect(await run.run('sylo details add --type phone --value "+81 3 1234 5678" --label Office')).toContain("Saved:");
    });

    test("a value only Sylo or a document showed is kept when the host's check finds they asked, and is refused when it does not", async () => {
      const details = memoryDetails(NOW);
      details.said = ["thanks, save that"];
      details.viewed = ["Your CityPower bill came in: account number 441022917, $52 due 12 Nov."];
      let asked = false;
      details.keepAsked = () => asked;
      const run = session({ details });
      expect(await run.run('sylo details add --type id --value 441022917 --label "CityPower account number"')).toContain("not_allowed");
      expect(details.held).toEqual([]);
      asked = true;
      expect(await run.run('sylo details add --type id --value 441022917 --label "CityPower account number"')).toContain("Saved:");
      expect(details.held.map((detail) => detail.value)).toEqual(["441022917"]);
    });

    test("a value they typed is theirs without a second check, as they wrote it down to punctuation and case", async () => {
      const details = memoryDetails(NOW);
      details.said = ["my gym number is gym-77821, remember it"];
      details.keepAsked = () => false;
      const run = session({ details });
      expect(await run.run('sylo details add --type id --value "GYM 77821" --label "Gym membership"')).toContain("Saved:");
    });

    test("needs no provenance for a birthday or a name, which their writers check by their own rules", async () => {
      const details = memoryDetails(NOW);
      details.said = ["3 May 1990"];
      const run = session({ details });
      expect(await run.run("sylo details add --type birthday --value 1990-05-03")).toContain("Saved:");
      expect(await run.run("sylo details add --type email --value ana@example.com")).toContain("invalid_flag_value");
    });

    test("a value read from a picture they sent goes to the host's check, and a message with no picture holds none", async () => {
      const details = memoryDetails(NOW);
      details.said = ["Keep my passport from this photo"];
      const run = session({ details });
      expect(await run.run("sylo details add --type id --value ZX4829163 --label Passport")).toContain("invalid_flag_value");
      details.pictured = true;
      details.keepAsked = () => false;
      expect(await run.run("sylo details add --type id --value ZX4829163 --label Passport")).toContain("not_allowed");
      details.keepAsked = () => true;
      expect(await run.run("sylo details add --type id --value ZX4829163 --label Passport")).toContain("Saved:");
    });
  });

  test("says it can't reach them where there is no book", async () => {
    expect(await session().run("sylo details list")).toContain("unavailable");
  });
});

describe("sylo details list: the address of a connected mail account", () => {
  const Gmail: ConnectionChoice = { id: "c1", label: "jo@example.com", provider: "gmail", level: "act", state: "ready" };
  const Lapsed: ConnectionChoice = { id: "c2", label: "old@example.com", provider: "gmail", level: "act", state: "lapsed" };
  const connectors: Connectors = {
    connection: async () => {
      throw new Error("no command here opens a connection");
    },
    accounts: async () => [Gmail, Lapsed],
  };
  const lab = () => {
    const details = memoryDetails(NOW);
    const run = session({ details, connectors });
    return { run, details };
  };
  const From = "From their connected accounts (use as theirs; not kept): email: jo@example.com";

  test("it is listed after what they keep, as an email to use and not kept; nothing is written", async () => {
    const { run, details } = lab();
    expect(await run.run("sylo details list")).toContain(`No details kept yet.\n\n${From}`);
    await run.run('sylo details add --type email --value "ana@example.com" --label Personal');
    const listed = await run.run("sylo details list");
    expect(listed.indexOf("ana@example.com")).toBeLessThan(listed.indexOf(From));
    expect(listed).not.toContain("old@example.com");
    expect(await run.run("sylo details list --type phone")).not.toContain("From their connected accounts");
    expect(details.held).toHaveLength(1);
  });
});
