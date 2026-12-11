import { STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN } from "@sylo/protocol/deployments-dev";
import { describe, expect, it } from "vitest";
import { isAppAsk, isBareAppAsk, statesAppPurpose } from "./app-ask.ts";

describe("an app ask", () => {
  it("is read from a making word, an article and the app", () => {
    expect(isAppAsk("Make me an app")).toBe(true);
    expect(isAppAsk("I want a habit tracker")).toBe(true);
    expect(isAppAsk("what's the weather")).toBe(false);
  });

  it("is bare only when nothing says what it does", () => {
    for (const text of [
      "make me an app",
      "Build an app.",
      "could you create me a new app please",
      "i need an app for me",
      "can you make me a new app?",
      "could you build me an app",
      "I want a new app",
      "can you make me a new app please?",
      "Can you make me a new app!",
    ]) {
      expect(isBareAppAsk(text)).toBe(true);
    }
    for (const text of ["make me a habit tracker app", "make me an app for my runs", "build an app that tracks sleep", "make me an app to track my spending"]) {
      expect(isBareAppAsk(text)).toBe(false);
    }
  });

  it("has a stated purpose in earlier words that are more than a bare ask or a greeting", () => {
    for (const text of ["I want to keep track of my runs", "something for my monthly budget please"]) {
      expect(statesAppPurpose(text)).toBe(true);
    }
    for (const text of [
      "make me an app",
      "hello there",
      "ok thanks a lot",
      "what's the weather like",
      "add milk to my list",
      "I went to the store yesterday morning",
      "the habit tracker app's Add button does nothing",
      "can you fix my weather app so it finds towns",
      "I went for a run this morning, please log it",
      "set a timer for my pasta",
    ]) {
      expect(statesAppPurpose(text)).toBe(false);
    }
  });
});

describe("an app asked for in other words", () => {
  it("reads 'in an app', 'as an app' and 'an app that' as an ask", () => {
    for (const text of [
      "show me my Claude usage in an app",
      "put my habits as an app",
      "I want an app that tracks my runs",
      "can you get me a small app for my budget",
      "make my weather into an app",
    ]) {
      expect(isAppAsk(text), text).toBe(true);
    }
  });

  it("does not read a plain mention of an app", () => {
    for (const text of ["I use an app that tracks my runs", "what's in the app store", "the weather app on my phone is slow"]) {
      expect(isAppAsk(text), text).toBe(false);
    }
  });
});

describe("a Hub page link", () => {
  it("reads an install ask with a sylo.im Hub page link as an app ask, on any app host", () => {
    for (const text of [
      `Install Sylo Dash from the Hub: ${DEV_APP_ORIGIN}/hub/page?id=sylo-dash-a84lubbm1p`,
      "Install Sylo Dash from the Hub: https://app.sylo.im/hub/page?id=sylo-dash-a84lubbm1p",
      `${STAGING_APP_ORIGIN}/hub/page?lang=en&id=sylo-dash-a84lubbm1p`,
    ]) {
      expect(isAppAsk(text), text).toBe(true);
    }
  });

  it("leaves other links alone", () => {
    for (const text of ["open https://example.com/hub/page?id=x", "https://app.sylo.im/settings?id=x", "https://notsylo.im/hub/page?id=x"]) {
      expect(isAppAsk(text), text).toBe(false);
    }
  });
});
