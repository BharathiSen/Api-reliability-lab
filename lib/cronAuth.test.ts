import { describe, expect, it } from "vitest";
import { isCronAuthorized } from "./cronAuth";

describe("isCronAuthorized", () => {
  it("accepts the exact Bearer header", () => {
    expect(isCronAuthorized("Bearer abc123", "abc123")).toBe(true);
  });

  it("tolerates stray whitespace from copy-paste on either side", () => {
    expect(isCronAuthorized("Bearer abc123 ", "abc123\n")).toBe(true);
  });

  it("rejects a wrong, missing or prefix-less secret", () => {
    expect(isCronAuthorized("Bearer nope", "abc123")).toBe(false);
    expect(isCronAuthorized(null, "abc123")).toBe(false);
    expect(isCronAuthorized("abc123", "abc123")).toBe(false);
  });

  it("rejects everything when no secret is configured", () => {
    expect(isCronAuthorized("Bearer ", undefined)).toBe(false);
    expect(isCronAuthorized("Bearer ", "  ")).toBe(false);
  });
});
