// The name guard without a model: a name the cited notes do not spell is spelled as they do, or its sentence goes.

import { describe, expect, it } from "vitest";
import { guardNames } from "./page-names.ts";

const words = {
  stop: new Set("the a an in on at by for from after before his her their its it he she they this that and but or also then".split(" ")),
  stem: (word: string) => word.toLowerCase(),
};
const guard = (sentence: string, notes: string[], own: string[] = []) => guardNames(sentence, notes, own, words);

describe("the name guard", () => {
  it("takes the invented Robotics off a customer the notes call Grönlund", () => {
    const out = guard("Saying no to CAN FD cost them Grönlund Robotics, which churned in December.", [
      "Noor said no to CAN FD and Grönlund churned in December.",
    ]);
    expect(out.text).toBe("Saying no to CAN FD cost them Grönlund, which churned in December.");
    expect(out.mended).toBe(1);
  });

  it("does not cut a name down to the head of another name the notes hold: 'United Kingdom' is not 'United'", () => {
    const out = guard("The core team was in the United Kingdom.", ["The core team is in the UK.", "Noor flew to the United States."]);
    expect(out.text).toBe("The core team was in the United Kingdom.");
  });

  it("keeps 'United Kingdom' where the notes write it as UK, though they use 'United' as a name of its own", () => {
    // the R5 backtest cut "Kingdom" off three times on the owner's page: the notes said "UK" and "US" and held "United" only as an airline
    const notes = ["Noor plans to move from the US to the UK to be with her team.", "Noor flew United to Lisbon.", "The core team is in the UK."];
    expect(guard("Noor was preparing to relocate to the United Kingdom long-term.", notes).text).toBe(
      "Noor was preparing to relocate to the United Kingdom long-term.",
    );
    expect(guard("The company has a United Kingdom subsidiary.", notes).text).toBe("The company has a United Kingdom subsidiary.");
    expect(guard("The company has a United Kingdom subsidiary.", ["The team is in the U.K.", "Noor flew United."]).text).toBe(
      "The company has a United Kingdom subsidiary.",
    );
  });

  it("does not take a company's closing word for the notes' initials", () => {
    const out = guard("Noor sold to Acme Industries.", ["Noor sold to Acme.", "Noor builds AI tools."]);
    expect(out.text).toBe("Noor sold to Acme.");
  });

  it("does not cut a name to a word the notes never write as a name", () => {
    const out = guard("Noor visited Crimson Harbour.", ["Noor liked the crimson sky.", "Noor sailed in a harbour."]);
    // neither word is held as a name of its own: nothing to cut to, and the sentence is left to the support call or goes
    expect(out.text === undefined || out.text.includes("Crimson Harbour")).toBe(true);
  });

  it("keeps Grönlund Robotics where the notes say it", () => {
    expect(guard("Grönlund Robotics churned in December.", ["Grönlund Robotics churned in December."]).text).toBe("Grönlund Robotics churned in December.");
  });

  it("gives Ferrite the Labs the notes close it with", () => {
    const out = guard("Marta Sørensen, her co-founder at Ferrite, remained a lasting contact.", [
      "Marta Sørensen was Noor's co-founder at Ferrite Labs and stayed a contact.",
    ]);
    expect(out.text).toBe("Marta Sørensen, her co-founder at Ferrite Labs, remained a lasting contact.");
  });

  it("gives the page's own name the notes' spelling too when the notes close it", () => {
    const out = guard("Ferrite was founded in 2019.", ["Ferrite Labs was founded in 2019."], ["Ferrite"]);
    expect(out.text).toBe("Ferrite Labs was founded in 2019.");
  });

  it("leaves Ferrite alone where a note spells it so", () => {
    expect(guard("Ferrite was founded in 2019.", ["Ferrite Labs was founded in 2019.", "Noor left Ferrite in 2021."]).text).toBe(
      "Ferrite was founded in 2019.",
    );
  });

  it("drops the sentence of an employer the notes never name", () => {
    expect(guard("At Kestrel, Aliyev owns software and cloud end to end.", ["Desmond owns software and cloud."], ["Desmond Aliyev"]).text).toBeUndefined();
  });

  it("lets a first name or a surname stand for the page's own person", () => {
    expect(guard("Aliyev owns software.", ["Desmond owns software."], ["Desmond Aliyev"]).text).toBe("Aliyev owns software.");
  });

  it("does not trim a person's second mention to a name the notes hold in full", () => {
    expect(guard("Marta was at Kongsberg.", ["Marta Sørensen was at Kongsberg."]).text).toBe("Marta was at Kongsberg.");
  });

  it("takes the surname off a person the notes call by one name", () => {
    expect(guard("Roshan Pillai is a partner at Cardamom Capital.", ["Roshan is a partner at Cardamom Capital."]).text).toBe(
      "Roshan is a partner at Cardamom Capital.",
    );
  });

  it("respells a code span in the notes' case", () => {
    expect(guard("Firmware tags take the form `Bosun-vX.Y.Z`.", ["Tags are bosun-vX.Y.Z."]).text).toBe("Firmware tags take the form `bosun-vX.Y.Z`.");
    expect(guard("Tags take the form `fw-vX.Y.Z`.", ["Tags are bosun-vX.Y.Z."]).text).toBeUndefined();
  });

  it("takes a word one letter off the notes' spelling", () => {
    expect(guard("She lived in Matosinhus.", ["She lived in Matosinhos."]).text).toBe("She lived in Matosinhos.");
  });

  it("does not read the first word of a sentence, a month or a linked page as a name", () => {
    const notes = ["Noor moved in March 2025."];
    expect(guard("Later, Noor moved in March 2025.", notes).text).toBe("Later, Noor moved in March 2025.");
    expect(guard("She joined [[org/kestrel|Kestrel Instruments]] in March 2025.", notes).text).toBe(
      "She joined [[org/kestrel|Kestrel Instruments]] in March 2025.",
    );
  });
});
