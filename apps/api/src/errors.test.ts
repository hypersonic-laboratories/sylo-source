import { describe, expect, it } from "vitest";
import { ApiError, errFields } from "./errors.ts";

describe("errFields", () => {
  it("keeps the class and a fixed code, never the message", () => {
    const pgError = Object.assign(new Error("Key (email)=(someone@example.com) already exists"), { code: "23505" });
    const nodeError = Object.assign(new Error("listen EADDRINUSE: address already in use 192.0.2.1:8080"), { code: "EADDRINUSE" });
    const ours = new ApiError("migrate.failed", "0002_notes failed");
    expect(errFields(pgError)).toEqual({ err_name: "Error", err_code: "23505" });
    expect(errFields(nodeError)).toEqual({ err_name: "Error", err_code: "EADDRINUSE" });
    expect(errFields(ours)).toEqual({ err_name: "ApiError", err_code: "migrate.failed" });
    expect(errFields(new TypeError("someone@example.com"))).toEqual({ err_name: "TypeError" });
    expect(errFields("a thrown string")).toEqual({ err_name: "NonError" });
  });

  it("drops a code that could carry data", () => {
    expect(errFields(Object.assign(new Error("x"), { code: "someone@example.com" }))).toEqual({ err_name: "Error" });
    expect(errFields(Object.assign(new Error("x"), { code: 42 }))).toEqual({ err_name: "Error" });
  });
});
