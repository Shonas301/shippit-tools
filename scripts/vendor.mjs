// fetches each tool's source at a pinned commit into container/vendor/<name> for the image build.
// from github, not a sibling folder, so a fresh clone builds
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// tool name -> public git repo + full commit sha. the commit has to be pushed
export const SOURCES = {
  "ddl-to-erd": { url: "https://github.com/Shonas301/ddl-to-erd.git", ref: "dd37a503b1e3a0f5328b2a3f4412f911f4c52fd7" },
};

export function vendor(name, { url, ref }, out = resolve(root, "container/vendor", name)) {
  const tmp = mkdtempSync(join(tmpdir(), `vendor-${name}-`));
  // no prompt: a private or missing repo fails here instead of waiting on a password
  const git = (...args) =>
    execFileSync("git", ["-C", tmp, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 64 * 1024 * 1024 });
  try {
    git("init", "-q", "--bare");
    // by sha: git checks what it gets against the hash
    git("fetch", "-q", "--depth=1", url, ref);
    const tar = git("archive", "--format=tar", ref);
    // only once the fetch worked, so a failed one keeps the last copy
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    execFileSync("tar", ["-x", "-C", out], { input: tar });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { name, sha: ref, out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [name, source] of Object.entries(SOURCES)) {
    const { sha, out } = vendor(name, source);
    console.log(`${name} @ ${sha.slice(0, 7)} -> ${out}`);
  }
}
