import { describe, expect, it } from "vitest";
import { lookedUp } from "./relevance.ts";

describe("lookedUp", () => {
  it.each([
    "Cheapest options found: Total Wine has Chamisul at 6.49.",
    "Total Wine has Chamisul priced at $6.49.",
    "Chamisul retails for $5 at Smart & Final.",
    "KP Asian Market is a listed Hwayo stockist.",
    "Press datelines have shifted between Los Angeles and Seattle.",
    "According to Crunchbase, Lumen Works was founded in 2019.",
    "The Founder Pass reportedly floated up to 0.7 ETH.",
    "The Fox Theater has two seats in stock for tonight.",
  ])("finds an errand's or a reading's words: %s", (text) => {
    expect(lookedUp(text)).toBe(true);
  });

  it.each([
    "Mira lives in Oakland, California.",
    "Mira is looking for a used Tesla Model Y near Oakland for about $30,000.",
    "Mira's rent is $2,400 a month.",
    "Mira founded Lumen Works in 2019.",
    "Mira's favourite alcoholic drink is soju.",
    "Mira buys soju at KP Asian Market.",
    "Mira has yoga at 7.30 on Mondays.",
    "Mira sold her car for $8,000 in 2025.",
    "Mira sells pottery for $40 a piece.",
    "Lumen Works raised a Series A in 2024.",
  ])("keeps a fact of a life: %s", (text) => {
    expect(lookedUp(text)).toBe(false);
  });
});
