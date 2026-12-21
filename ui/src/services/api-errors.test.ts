import { describe, expect, it } from "vitest";
import {
  errorMessage,
  hasApiCode,
  isAbortError,
  isNetworkError,
} from "./api-errors";
import { ApiError } from "./http.client";

describe("api errors", () => {
  it("tells an abort from other errors", () => {
    const plainAbort = Object.assign(new Error("stop"), { name: "AbortError" });
    expect(isAbortError(new DOMException("stop", "AbortError"))).toBe(true);
    expect(isAbortError(new DOMException("x", "SyntaxError"))).toBe(false);
    expect(isAbortError(plainAbort)).toBe(true);
    expect(isAbortError(new Error("stop"))).toBe(false);
  });

  it("counts only a request that never reached the server as a network failure", () => {
    expect(isNetworkError(new ApiError(0, { NETWORK_ERROR: "offline" }))).toBe(
      true,
    );
    expect(
      isNetworkError(new ApiError(500, { INTERNAL_ERROR: "broken" })),
    ).toBe(false);
  });

  it("finds an error code only on an API error", () => {
    const coded = new ApiError(409, { NAME_TAKEN: "Taken." });
    expect(hasApiCode(coded, "NAME_TAKEN")).toBe(true);
    expect(hasApiCode(coded, "NOT_FOUND")).toBe(false);
    expect(hasApiCode(new Error("x"), "NAME_TAKEN")).toBe(false);
  });

  it.each([
    ["an abort", new DOMException("x", "AbortError"), ""],
    [
      "a network failure",
      new ApiError(0, { NETWORK_ERROR: "x" }),
      "Cannot reach the Vault server.",
    ],
    ["an error with a message", new Error("Nope."), "Nope."],
    ["an error with an empty message", new Error(""), "Fallback."],
    ["something that isn't an error", "weird", "Fallback."],
  ])("picks the message for %s", (_kind, cause, message) => {
    expect(errorMessage(cause, "Fallback.")).toBe(message);
  });
});
