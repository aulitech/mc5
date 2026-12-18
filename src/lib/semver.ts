// semver.ts — Semantic versions (semver.org) as firmware tags and Cato's own
// version string use them: "1.0.1", "v1.1.0-pre", "1.0.0-rc.7+build".

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  /** Pre-release identifiers ("rc.7" → ["rc", "7"]); empty for a release. */
  prerelease: string[];
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9a-z-]+(?:\.[0-9a-z-]+)*))?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i;

/** Parse a version, allowing a leading "v". Null if it isn't one. */
export function parseSemVer(text: string | undefined | null): SemVer | null {
  const m = SEMVER.exec((text ?? "").trim());
  if (!m) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], prerelease: m[4] ? m[4].split(".") : [] };
}

const isNumeric = (id: string) => /^\d+$/.test(id);

function compareIdentifiers(a: string, b: string): number {
  if (isNumeric(a) && isNumeric(b)) return Math.sign(+a - +b);
  if (isNumeric(a)) return -1; // numeric identifiers sort before alphanumeric ones
  if (isNumeric(b)) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Negative, zero or positive as `a` is lower than, equal to or higher than `b`. Build metadata is ignored. */
export function compareSemVer(a: SemVer, b: SemVer): number {
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (core) return Math.sign(core);
  // A pre-release is lower than the release itself.
  if (!a.prerelease.length || !b.prerelease.length) return b.prerelease.length - a.prerelease.length;
  for (let i = 0; i < Math.min(a.prerelease.length, b.prerelease.length); i++) {
    const c = compareIdentifiers(a.prerelease[i], b.prerelease[i]);
    if (c) return c;
  }
  return Math.sign(a.prerelease.length - b.prerelease.length);
}
