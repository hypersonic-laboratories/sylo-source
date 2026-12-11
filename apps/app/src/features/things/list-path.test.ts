import { describe, expect, it } from "vitest";

import { isDetailPath, listPath, sameNavigator } from "./list-path";

describe("where a Tasks row opens its task", () => {
  it("is the list's own address when no task is open", () => {
    expect(listPath("/things")).toBe("/things");
    expect(listPath("/things/")).toBe("/things");
  });

  it("is still the list's, not the open task's, when a to-do's page is open: a row opens /things/<id>, never /things/<id>/<id>", () => {
    expect(listPath("/things/connect")).toBe("/things");
    expect(listPath("/things/connect/")).toBe("/things");
  });

  it("is the list's when a run's page (/task/<id>) or a settings page is on top of it", () => {
    expect(listPath("/task/abc")).toBe("/things");
    expect(listPath("/settings/emergency-kit")).toBe("/things");
    expect(listPath("/chat")).toBe("/things");
  });

  it("keeps a prefix the route sits under", () => {
    expect(listPath("/lab/things")).toBe("/lab/things");
    expect(listPath("/lab/things/dev-import")).toBe("/lab/things");
  });
});

describe("whether a task's own page is the route", () => {
  it("is for a to-do's page and a run's page, not for the list or a settings page", () => {
    expect(isDetailPath("/things/connect")).toBe(true);
    expect(isDetailPath("/task/abc")).toBe(true);
    expect(isDetailPath("/lab/things/dev-import")).toBe(true);
    expect(isDetailPath("/things")).toBe(false);
    expect(isDetailPath("/things/")).toBe(false);
    expect(isDetailPath("/settings/emergency-kit")).toBe(false);
    expect(isDetailPath("/chat")).toBe(false);
  });
});

describe("whether a replace stays inside one navigator", () => {
  it("is true from a to-do's page to a to-do's page, and from a run's page to a run's page", () => {
    expect(sameNavigator("/things/connect", "/things/morning")).toBe(true);
    expect(sameNavigator("/task/a", "/task/b")).toBe(true);
  });
  it("is false across them, either way: the root stack's page and the tabs' page are different navigators", () => {
    expect(sameNavigator("/things/connect", "/task/b")).toBe(false);
    expect(sameNavigator("/task/a", "/things/connect")).toBe(false);
  });
});
