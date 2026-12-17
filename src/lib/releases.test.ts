import { afterEach, describe, expect, it, vi } from "vitest";
import { compareInstalled, fetchFirmwareAsset, fetchReleases, isPrerelease, latestRelease, type Release } from "./releases";

const reply = (body: string, status: number, contentType: string) =>
  vi.stubGlobal("fetch", async () => new Response(body, { status, headers: { "Content-Type": contentType } }));

afterEach(() => vi.unstubAllGlobals());

describe("release errors", () => {
  it("pass on the function's own reason", async () => {
    reply("GITHUB_TOKEN is not configured", 500, "text/plain;charset=UTF-8");
    await expect(fetchReleases()).rejects.toThrow("Release check failed (500): GITHUB_TOKEN is not configured");
    await expect(fetchFirmwareAsset({ id: 1, name: "a.uf2", size: 1 })).rejects.toThrow(
      "Firmware download failed (500): GITHUB_TOKEN is not configured",
    );
  });

  it("leave out an HTML error page", async () => {
    reply("<!DOCTYPE html><title>Page not found</title>", 404, "text/html; charset=utf-8");
    await expect(fetchReleases()).rejects.toThrow(/^Release check failed \(404\)$/);
  });

  it("say where the release check runs when it isn't there", async () => {
    reply("<!doctype html><div id=root></div>", 200, "text/html");
    await expect(fetchReleases()).rejects.toThrow("/api/releases isn't available here (it runs on Netlify).");
  });

  it("return the releases when the function answers", async () => {
    const releases = [{ id: 1, name: "v1.0.1", tag_name: "v1.0.1", published_at: "", assets: [] }];
    reply(JSON.stringify(releases), 200, "application/json");
    await expect(fetchReleases()).resolves.toEqual(releases);
  });
});

const rel = (tag_name: string, prerelease = false, name = tag_name): Release => ({
  id: 0,
  name,
  tag_name,
  published_at: "",
  prerelease,
  assets: [],
});

// As on GitHub: newest first, rc7 published without the pre-release mark.
const RELEASES = [
  rel("v1.1.0-pre", true, "v1.1.0-prerelease"),
  rel("v1.0.1"),
  rel("v1.0.0"),
  rel("v1.0.0-rc7"),
  rel("v1.0.0-rc5", true),
  rel("v0.2.0-hotfix.2", false, "v0.2.0 Hotfix-2"),
];

describe("latestRelease", () => {
  it("picks the highest release, leaving pre-releases out", () => {
    expect(latestRelease(RELEASES)?.tag_name).toBe("v1.0.1");
  });

  it("includes pre-releases when asked (Experimental)", () => {
    expect(latestRelease(RELEASES, { includePrereleases: true })?.tag_name).toBe("v1.1.0-pre");
  });

  it("goes by version, not by order or date", () => {
    expect(latestRelease([rel("v0.9.0"), rel("v1.10.0"), rel("v1.9.0")])?.tag_name).toBe("v1.10.0");
  });

  it("skips releases whose version can't be read, and finds none in an empty list", () => {
    expect(latestRelease([rel("nightly"), rel("v1.0.0")])?.tag_name).toBe("v1.0.0");
    expect(latestRelease([])).toBeNull();
  });
});

describe("isPrerelease", () => {
  it("counts GitHub's mark or a pre-release version", () => {
    expect(isPrerelease(rel("v1.1.0-pre", true))).toBe(true);
    expect(isPrerelease(rel("v1.0.0-rc7"))).toBe(true);
    expect(isPrerelease(rel("v1.0.1"))).toBe(false);
  });
});

describe("compareInstalled", () => {
  const latest = rel("v1.0.1");
  it("compares Cato's version with the release by semantic version", () => {
    expect(compareInstalled(latest, "1.0.0")).toBe("older");
    expect(compareInstalled(latest, "1.0.1-rc1")).toBe("older");
    expect(compareInstalled(latest, "1.0.1")).toBe("same");
    expect(compareInstalled(latest, "V1.0.1")).toBe("same");
    expect(compareInstalled(latest, "1.1.0-pre")).toBe("newer");
    expect(compareInstalled(latest, "1.0.10")).toBe("newer");
  });

  it("can't tell when Cato's version isn't a semantic version (the update is still offered)", () => {
    expect(compareInstalled(latest, undefined)).toBe("unknown");
    expect(compareInstalled(latest, "OOTB")).toBe("unknown");
  });
});
