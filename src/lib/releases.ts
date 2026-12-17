// releases.ts — Firmware release lookup and download. The firmware repo is
// private, so the GitHub calls happen server-side in netlify/functions
// (releases.ts, asset.ts), which hold the token; the browser only ever talks
// to /api/releases and /api/asset.

import { compareSemVer, parseSemVer, type SemVer } from "./semver";

export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
}

export interface Release {
  id: number;
  name: string;
  tag_name: string;
  published_at: string;
  /** Marked as a pre-release on GitHub. */
  prerelease?: boolean;
  assets: ReleaseAsset[];
}

// The functions answer a failure with a short plain-text reason (e.g.
// "GITHUB_TOKEN is not configured"), which the error passes on. Anything else
// (an HTML error page) is left out.
async function failure(res: Response, what: string) {
  const isText = res.headers.get("content-type")?.startsWith("text/plain");
  const reason = isText ? (await res.text().catch(() => "")).trim() : "";
  return new Error(`${what} (${res.status})${reason && reason.length <= 200 ? `: ${reason}` : ""}`);
}

/** The published (non-draft) firmware releases, newest first. */
export async function fetchReleases(): Promise<Release[]> {
  const res = await fetch("/api/releases");
  if (!res.ok) throw await failure(res, "Release check failed");
  // Without the Netlify functions (e.g. `npm run dev`), /api/releases is the
  // app's own page.
  if (!res.headers.get("content-type")?.includes("json")) {
    throw new Error("Release check failed: /api/releases isn't available here (it runs on Netlify).");
  }
  return res.json();
}

export async function fetchFirmwareAsset(asset: ReleaseAsset): Promise<Blob> {
  const res = await fetch(`/api/asset?id=${encodeURIComponent(asset.id)}`);
  if (!res.ok) throw await failure(res, "Firmware download failed");
  return res.blob();
}

/** A release's version, from its tag or else its name. Null if neither is a semantic version. */
export const releaseVersion = (release: Release): SemVer | null =>
  parseSemVer(release.tag_name) ?? parseSemVer(release.name);

/**
 * Marked as a pre-release on GitHub, or versioned as one ("1.1.0-pre",
 * "1.0.0-rc7"): some release candidates were published without the mark.
 */
export function isPrerelease(release: Release): boolean {
  return !!release.prerelease || !!releaseVersion(release)?.prerelease.length;
}

/**
 * The release with the highest semantic version. Pre-releases only count with
 * `includePrereleases`; releases whose version can't be read never do.
 */
export function latestRelease(releases: Release[], { includePrereleases = false } = {}): Release | null {
  let best: { release: Release; version: SemVer } | null = null;
  for (const release of releases) {
    const version = releaseVersion(release);
    if (!version || (!includePrereleases && isPrerelease(release))) continue;
    if (!best || compareSemVer(version, best.version) > 0) best = { release, version };
  }
  return best?.release ?? null;
}

/**
 * Cato's firmware against `release`: "older" (offer the update), "same",
 * "newer" (e.g. a pre-release on Cato), or "unknown" when Cato's version
 * can't be read as a semantic version, which still offers the update.
 */
export function compareInstalled(
  release: Release,
  deviceVersion: string | undefined,
): "older" | "same" | "newer" | "unknown" {
  const installed = parseSemVer(deviceVersion);
  const offered = releaseVersion(release);
  if (!installed || !offered) return "unknown";
  const c = compareSemVer(installed, offered);
  return c < 0 ? "older" : c > 0 ? "newer" : "same";
}
