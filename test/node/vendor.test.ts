import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script, no types
import { SOURCES, vendor } from "../../scripts/vendor.mjs";

// a real repo over file://, so git's fetch-by-sha is what runs. no network
describe("vendor", () => {
  let tmp: string;
  let repo: string;
  let out: string;
  let pinned: string;

  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  const commit = (body: string) => {
    writeFileSync(join(repo, "a.txt"), body);
    git("add", "a.txt");
    git("commit", "-qm", body);
    return git("rev-parse", "HEAD");
  };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "vendor-test-"));
    repo = join(tmp, "repo");
    out = join(tmp, "out");
    execFileSync("git", ["init", "-q", repo]);
    pinned = commit("pinned");
    commit("newer");
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("writes the pinned commit, not the branch tip", () => {
    vendor("x", { url: pathToFileURL(repo).href, ref: pinned }, out);
    expect(readFileSync(join(out, "a.txt"), "utf8")).toBe("pinned");
  });

  it("drops files left from an earlier vendor", () => {
    vendor("x", { url: pathToFileURL(repo).href, ref: pinned }, out);
    writeFileSync(join(out, "stale.txt"), "");
    vendor("x", { url: pathToFileURL(repo).href, ref: pinned }, out);
    expect(existsSync(join(out, "stale.txt"))).toBe(false);
  });

  it("throws on a missing commit and keeps the last good copy", () => {
    vendor("x", { url: pathToFileURL(repo).href, ref: pinned }, out);
    expect(() => vendor("x", { url: pathToFileURL(repo).href, ref: "0".repeat(40) }, out)).toThrow(/git/);
    expect(readFileSync(join(out, "a.txt"), "utf8")).toBe("pinned");
  });
});

// a fresh clone has no sibling folders, and a branch or tag moves under us
describe("vendor sources", () => {
  it("come from https at a full commit sha", () => {
    for (const { url, ref } of Object.values(SOURCES) as { url: string; ref: string }[]) {
      expect(url).toMatch(/^https:\/\/github\.com\//);
      expect(ref).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});
