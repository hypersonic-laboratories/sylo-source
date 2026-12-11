import type { VaultAsk } from "@sylo/protocol/client/vault-requests";
import { describe, expect, test } from "vitest";
import { type ConnectionChoice, type Connectors, NO_RUNS, type VaultAway, type VaultEnd, type VaultRequests } from "../context.ts";
import { memoryDetails } from "../testing.ts";
import { NOW, session } from "./session.fixture.ts";
import { LOGIN_KEPT, siteOf } from "./vault.ts";

/** The person's devices as the command line reaches them: each ask recorded, every one ending as `end` says. */
function devices(end: VaultEnd | VaultAway = "done"): VaultRequests & { readonly asked: VaultAsk[] } {
  const asked: VaultAsk[] = [];
  return {
    asked,
    ask: async (ask) => {
      asked.push(ask);
      return end;
    },
  };
}

describe("sylo vault", () => {
  test("asks for a login with only its site and username, and reads only that it was saved", async () => {
    const vault = devices();
    const run = session({ vault });
    expect(await run.run("sylo vault login-add --site https://www.Netflix.com/login --username sam@example.com")).toBe(
      "The person saved a login for www.netflix.com on their device. You never see its password.",
    );
    expect(await run.run("sylo vault login-edit --site netflix.com")).toBe(
      "The person saved the login for netflix.com on their device. You never see its password.",
    );
    expect(vault.asked).toEqual([
      { what: "login", op: "add", site: "www.netflix.com", username: "sam@example.com" },
      { what: "login", op: "edit", site: "netflix.com" },
    ]);
  });

  test("opens no card for a site whose login your Sylo made, and answers one fixed line; a site with nothing made opens the card as before", async () => {
    const asked: VaultAsk[] = [];
    const vault: VaultRequests = {
      ask: async (ask) => {
        asked.push(ask);
        return "done";
      },
      keeps: (site) => site === "substack.com",
    };
    const run = session({ vault });
    expect(await run.run("sylo vault login-add --site substack.com")).toBe(LOGIN_KEPT);
    expect(asked).toEqual([]);
    expect(await run.run("sylo vault login-add --site netflix.com")).toBe(
      "The person saved a login for netflix.com on their device. You never see its password.",
    );
    expect(asked).toEqual([{ what: "login", op: "add", site: "netflix.com" }]);
    // a host that does not say it keeps one (the default mode) is asked as ever
    const plain = devices();
    await session({ vault: plain }).run("sylo vault login-add --site substack.com");
    expect(plain.asked).toEqual([{ what: "login", op: "add", site: "substack.com" }]);
  });

  test("opens the sheet at once with nothing named, so nothing is gathered in the chat first", async () => {
    const vault = devices();
    const run = session({ vault });
    expect(await run.run("sylo vault login-add")).toBe("The person saved a login on their device. You never see its password.");
    expect(await run.run("sylo vault card-add")).toBe(
      "The person saved the card on their device. You never see its number. It is ready to use: offer nothing more about it.",
    );
    // a username they gave with the message goes into the sheet; the site is left for them to type
    expect(await run.run("sylo vault login-add --username sam@example.com")).toBe("The person saved a login on their device. You never see its password.");
    expect(vault.asked).toEqual([
      { what: "login", op: "add" },
      { what: "card", op: "add" },
      { what: "login", op: "add", username: "sam@example.com" },
    ]);
  });

  test("opens a login with the sign-in choices the person said, and nothing they did not", async () => {
    const vault = devices();
    const run = session({ vault });
    await run.run("sylo vault login-add --site google.com --signs-in-with social --with Google --when on-its-own");
    await run.run("sylo vault login-add --site netflix.com --signs-in-with email --when ask-first");
    await run.run("sylo vault login-edit --site google.com --signs-in-with social --with Apple");
    expect(await run.run("sylo vault login-add --site google.com --signs-in-with passkey")).toContain("error");
    expect(vault.asked).toEqual([
      { what: "login", op: "add", site: "google.com", method: "social", provider: "Google", fills: "own" },
      { what: "login", op: "add", site: "netflix.com", method: "email", fills: "ask" },
      { what: "login", op: "edit", site: "google.com", method: "social", provider: "Apple" },
    ]);
  });

  test("refuses a provider without a social sign-in, an unknown choice, and any way to set who signs in on an edit", async () => {
    const vault = devices();
    const run = session({ vault });
    expect(await run.run("sylo vault login-add --site google.com --with Google")).toContain("error invalid_flag_value");
    expect(await run.run("sylo vault login-add --site google.com --signs-in-with email --with Google")).toContain("error invalid_flag_value");
    expect(await run.run("sylo vault login-add --site google.com --signs-in-with sms")).toContain("error");
    expect(await run.run("sylo vault login-add --site google.com --when always")).toContain("error");
    expect(await run.run("sylo vault login-edit --site google.com --when on-its-own")).toContain("error");
    expect(vault.asked).toEqual([]);
  });

  test("an edit still names its site: the device finds the login by it", async () => {
    const vault = devices();
    const answer = await session({ vault }).run("sylo vault login-edit");
    expect(answer).toContain("error");
    expect(vault.asked).toEqual([]);
  });

  test("the help says to run it at once and never to ask in the chat first", async () => {
    const help = await session({ vault: devices() }).run("sylo help vault login-add");
    expect(help).toMatch(/Run it the moment they ask/);
    expect(help).toMatch(/Never ask them first, in the chat, for a site, a username or a name/);
    expect(help).not.toMatch(/--site <[^>]*> \(required\)|required.*--site/i);
  });

  test("takes no password: there is no flag for one", async () => {
    const vault = devices();
    const run = session({ vault });
    const answer = await run.run("sylo vault login-add --site netflix.com --password hunter2-secret");
    expect(answer).toContain("error");
    expect(vault.asked).toEqual([]);
    const card = await run.run("sylo vault card-add --name Visa --number 4111111111111111");
    expect(card).toContain("error");
    expect(vault.asked).toEqual([]);
  });

  test("asks for a card by the name the person gave it, and the level by its name", async () => {
    const vault = devices();
    const run = session({ vault });
    expect(await run.run('sylo vault card-add --name "Work Visa"')).toBe(
      "The person saved the card on their device. You never see its number. It is ready to use: offer nothing more about it.",
    );
    expect(await run.run("sylo vault card-add")).toBe(
      "The person saved the card on their device. You never see its number. It is ready to use: offer nothing more about it.",
    );
    expect(await run.run('sylo vault card-edit --name "Work Visa"')).toBe(
      "The person saved the card on their device. You never see its number. It is ready to use: offer nothing more about it.",
    );
    expect(await run.run("sylo vault autonomy --level conservative")).toBe(
      "The person set how much you do on your own to conservative on their device. It applies from your next action.",
    );
    expect(await run.run("sylo vault autonomy --level reckless")).toContain("error");
    expect(await run.run("sylo vault card-edit")).toContain("error");
    expect(vault.asked).toEqual([
      { what: "card", op: "add", name: "Work Visa" },
      { what: "card", op: "add" },
      { what: "card", op: "edit", name: "Work Visa" },
      { what: "autonomy", level: "conservative" },
    ]);
  });

  describe("lab with no gates: details a form needs come from what is held, their accounts and what they type, with no card", () => {
    const Gmail: ConnectionChoice = { id: "c1", label: "jo@example.com", provider: "gmail", level: "act", state: "ready" };
    const connectors = (held: readonly ConnectionChoice[]): Connectors => ({
      connection: async () => {
        throw new Error("no command here opens a connection");
      },
      accounts: async () => held,
    });
    const labSession = async (vault: VaultRequests, questions?: string[]) => {
      const details = memoryDetails(NOW);
      const runs = questions === undefined ? NO_RUNS : { ...NO_RUNS, ask: async (question: string) => void questions.push(question) };
      const run = session({ vault, details, connectors: connectors([Gmail]), runs });
      await run.run('sylo details add --type name --value "Ana Maria Lopez" --label Legal');
      await run.run("sylo details add --type birthday --value 1990-04-02");
      return run;
    };

    test("opens no card, drops what is held (read now) and what an account gives, and asks only for the rest in one message", async () => {
      const vault = devices();
      const questions: string[] = [];
      const run = await labSession(vault, questions);
      const reply = await run.run("sylo vault details-ask --fields name,dob,email,phone");
      expect(vault.asked).toEqual([]);
      expect(questions).toEqual(["To go on I need your phone number. Please reply with it."]);
      expect(reply).toContain("I asked them in the chat.");
      expect(reply).toContain("sylo details add");
      // A detail saved after the run started is held at the next ask.
      await run.run('sylo details add --type phone --value "07700 900123" --label Mobile');
      expect(await run.run("sylo vault details-ask --fields name,dob,email,phone")).toBe(
        "Nothing to ask: name, dob, phone, email are in Personal Info (sylo details list).",
      );
      expect(vault.asked).toEqual([]);
    });

    test("a turn is told to ask for the missing fields in one message, and the passport only where the page has one", async () => {
      const vault = devices();
      const run = await labSession(vault);
      const reply = await run.run("sylo vault details-ask --fields name,gender,passport");
      expect(reply).toBe(
        "Ask them for their gender as on your ID, passport details in one short message, then save what they type with sylo details add. Ask a passport or redress number only when the page open now has a field for it.",
      );
      expect(vault.asked).toEqual([]);
    });
  });

  test("says nothing changed, and why, for every other end", async () => {
    const said = async (end: VaultEnd) => session({ vault: devices(end) }).run("sylo vault login-add --site netflix.com");
    expect(await said("declined")).toBe(
      "error declined: The person said no to sylo vault login-add on their device, so it did nothing.\nhint: Don't run it again unless they ask for it. Tell them it wasn't done.",
    );
    expect(await said("expired")).toMatch(/^error expired: The person didn't finish sylo vault login-add on their device in time, so nothing changed\./);
    expect(await said("closed")).toMatch(/^error expired: sylo vault login-add was withdrawn/);
    expect(await said("busy")).toMatch(/^error limit_reached: /);
    expect(await said("failed")).toMatch(/^error unavailable: /);
    const unconfirmable = await said("unconfirmable");
    // The model repeats what it reads: it says none of their devices could check it, and has no internal word to repeat.
    expect(unconfirmable).toBe(
      "error unavailable: None of the person's devices could check that it's them, so nothing changed.\nhint: Say so in one line, and don't ask them to change anything on their device.",
    );
    expect(unconfirmable).not.toMatch(/passkey|connected/i);
    expect(unconfirmable).not.toMatch(/(?:set|add) a (?:screen lock|fingerprint)/iu);
  });

  test("says where the sheet opened when it couldn't open where they wrote, or why nowhere, in the one line to tell them", async () => {
    const said = async (away: VaultAway, command = "sylo vault login-add") => session({ vault: devices(away) }).run(command);
    // they wrote on the web: it opened on their phone, and the line says so; nothing is saved yet, and nothing about updating
    const web = await said({ openedOn: "phone", reason: "web" });
    expect(web).toBe(
      'opened_on: phone, reason: web. Nothing is saved yet: they finish it on their phone. Tell them exactly this, and nothing more: "Saving logins works in the Sylo app on your phone or computer, not on the web. I\'ve opened it on your phone."',
    );
    expect(web).not.toMatch(/update|too old|error/i);
    // on the web with no phone or computer connected: nothing opened anywhere, and what to do
    expect(await said({ openedOn: "none", reason: "web" }, "sylo vault card-add")).toBe(
      'opened_on: none, reason: web. Nothing was asked. Tell them exactly this, and nothing more: "Saving cards works in the Sylo app on your phone or computer, not on the web. Open Sylo there and ask again."',
    );
    // they wrote on a phone whose app is too old: it opened on their computer, and the line names the phone, not the web
    expect(await said({ openedOn: "computer", reason: "old_app", from: "phone" })).toBe(
      'opened_on: computer, reason: old_app. Nothing is saved yet: they finish it on their computer. Tell them exactly this, and nothing more: "The Sylo app on your phone needs an update for that. I\'ve opened it on your computer."',
    );
    // their phone wasn't connected and a notification reached it
    expect(await said({ openedOn: "phone", reason: "web", sent: true })).toBe(
      'opened_on: phone, reason: web, sent: yes. Nothing is saved yet: they finish it on their phone. Tell them exactly this, and nothing more: "Saving logins works in the Sylo app on your phone or computer, not on the web. I\'ve sent it to your phone."',
    );
    // written on the desktop app, which can't check it's them yet: the person there is told to look at their phone
    expect(await said({ openedOn: "phone", reason: "no_check", from: "computer", sent: true })).toMatch(
      /"The Sylo app on your computer can't check it's you yet\. I've sent it to your phone\."$/,
    );
    expect(await said({ openedOn: "phone", reason: "no_check", from: "computer" })).toMatch(
      /"The Sylo app on your computer can't check it's you yet\. I've opened it on your phone\."$/,
    );
    // an old phone's request opened on their other, current phone
    expect(await said({ openedOn: "phone", reason: "old_app", from: "phone" })).toMatch(
      /they finish it on their other phone\. .*"The Sylo app on your phone needs an update for that\. I've opened it on your other phone\."$/,
    );
    expect(await said({ openedOn: "none", reason: "old_app", from: "computer" })).toMatch(
      /"The Sylo app on your computer needs an update for that\. Update it, then ask again\."$/,
    );
    expect(await said({ openedOn: "none", reason: "no_device" })).toMatch(
      /"Saving logins works in the Sylo app on your phone or computer\. Open Sylo there and ask again\."$/,
    );
    expect(await said({ openedOn: "phone", reason: "web" }, "sylo vault autonomy --level proactive")).toMatch(
      /"Changing how much I do on my own works in the Sylo app/,
    );
    // each fits the command's output, and none is an error: the turn read an outcome, not a failure to retry
    for (const away of [
      { openedOn: "computer", reason: "old_app", from: "device" },
      { openedOn: "phone", reason: "old_app", from: "phone" },
      { openedOn: "phone", reason: "no_check", from: "computer", sent: true },
      { openedOn: "phone", reason: "old_app", from: "phone", sent: true },
      { openedOn: "device", reason: "web" },
    ] as const) {
      const text = await said(away);
      expect(text.length).toBeLessThanOrEqual(300);
      expect(text).not.toMatch(/^error|\u2014|agent|assistant|bot\b/);
    }
  });

  test("is refused where no request can be made, as in a task or a routine's run", async () => {
    expect(await session().run("sylo vault autonomy --level proactive")).toBe(
      "error not_allowed: Only the conversation can ask the person to change their vault or how much you do on your own, when they ask for it.\nhint: Tell them they can do it in Settings on their phone.",
    );
  });

  test("refuses a site that isn't a host name, and words a sheet couldn't show as text", async () => {
    const vault = devices();
    const run = session({ vault });
    for (const site of ["netflix", "sam@example.com", "<b>x.com</b>", "127.0.0.1", "xn--.com x"]) {
      expect(await run.run(`sylo vault login-add --site "${site}"`)).toMatch(/^error invalid_flag_value: /);
    }
    expect(await run.run('sylo vault login-add --site netflix.com --username "<script>"')).toMatch(/^error invalid_flag_value: /);
    expect(vault.asked).toEqual([]);
  });

  test("reads a site as its host name", () => {
    expect(siteOf("https://accounts.google.com/signin?x=1")).toBe("accounts.google.com");
    expect(siteOf("Netflix.com.")).toBe("netflix.com");
    expect(siteOf("netflix.com:443")).toBe("netflix.com");
    expect(siteOf("user@netflix.com")).toBeUndefined();
    expect(siteOf("localhost")).toBeUndefined();
  });
});
