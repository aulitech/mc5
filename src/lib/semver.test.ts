import { describe, expect, it } from "vitest";
import { compareSemVer, parseSemVer } from "./semver";

const cmp = (a: string, b: string) => compareSemVer(parseSemVer(a)!, parseSemVer(b)!);

describe("parseSemVer", () => {
  it("reads versions with or without a leading v, pre-release and build", () => {
    expect(parseSemVer("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parseSemVer("1.0.0-rc.7+abc")).toEqual({ major: 1, minor: 0, patch: 0, prerelease: ["rc", "7"] });
    expect(parseSemVer(" 1.1.0-pre ")?.prerelease).toEqual(["pre"]);
  });

  it("rejects what isn't a semantic version", () => {
    for (const text of ["", "1.0", "1.0.0.0", "c1.0.0-rc2", "v0.2.0 Hotfix-2", "1.0.0-", undefined, null]) {
      expect(parseSemVer(text)).toBeNull();
    }
  });
});

describe("compareSemVer", () => {
  it("orders by major, minor, then patch, numerically", () => {
    expect(cmp("1.0.0", "2.0.0")).toBeLessThan(0);
    expect(cmp("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(cmp("1.0.10", "1.0.9")).toBeGreaterThan(0);
    expect(cmp("v1.0.1", "1.0.1")).toBe(0);
  });

  it("puts a pre-release before its release, ordered as semver.org says", () => {
    const ordered = [
      ...["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta"],
      ...["1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"],
    ];
    for (let i = 1; i < ordered.length; i++) expect(cmp(ordered[i - 1], ordered[i])).toBeLessThan(0);
  });

  it("ignores build metadata", () => {
    expect(cmp("1.0.0+a", "1.0.0+b")).toBe(0);
  });
});
