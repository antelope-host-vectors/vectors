// Pull-request guard for the change rules in README.md:
//   * adding a case is allowed at any time;
//   * changing a case's expected outcome is a consensus change: it needs both implementations' maintainers;
//   * removing a case needs a reason (in the pull request) and, as it drops a consensus check, the same agreement.
//
// It compares every vector file on the commit where the pull request left main with the head commit, so what main
// changed since then does not count. A case counts as changed when its expected outcome, its inputs (with blobs
// resolved) or its memory differ, or when it is gone. A change to the file's function, module, signature,
// activation or args counts for every case in that file.
//
// If anything counts, the pull request needs, from every side listed in .github/MAINTAINERS.json
// `outcome_changes_need` (as it is on main, so a pull request can't change who must agree to it), one maintainer
// who approved the latest head commit or who wrote the pull request.
//
//   node tools/outcome-guard.mjs <main-ref> [<head-ref>]   list what counts, locally (no approval check)
//   in GitHub Actions (pull_request, pull_request_review)  list what counts and check the approvals, in a checkout
//                                                          of main that also has the pull request's head commit

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 << 20 });

const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : null;
const pr = event?.pull_request;
const main = pr ? "HEAD" : process.argv[2];
const head = pr ? pr.head.sha : (process.argv[3] ?? "HEAD");
if (!main) {
  console.log("usage: node tools/outcome-guard.mjs <main-ref> [<head-ref>]");
  process.exit(2);
}
// Stops here when the head commit was not fetched: a missing commit must not look like removed files.
const base = git("merge-base", main, head).trim();

// the vector files: every *.json at the root except the schema
const vectorFiles = (ref) => git("ls-tree", "--name-only", ref).split("\n")
  .filter((n) => n.endsWith(".json") && n !== "host-vectors.schema.json");
const load = (ref, name) => {
  try { return JSON.parse(git("show", `${ref}:${name}`)); } catch { return null; }
};

// a case as everything its outcome depends on, blobs written out
function caseKey(file, c) {
  const resolve = (v) => {
    if (Array.isArray(v)) return v.map(resolve);
    if (v && typeof v === "object") {
      if (typeof v.blob === "string" && Object.keys(v).length === 1) return { hex: file.blobs?.[v.blob] ?? null };
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, resolve(v[k])]));
    }
    return v;
  };
  return JSON.stringify(resolve({ inputs: c.inputs, memory: c.memory ?? file.memory, expect: c.expect }));
}
const fileKey = (f) => JSON.stringify([f.function, f.module ?? "env", f.signature, f.activation, f.args]);

const counted = [];
for (const name of vectorFiles(base)) {
  const before = load(base, name);
  const after = load(head, name);
  if (!before) continue;
  if (!after) { counted.push(`${name}: file removed (${before.cases.length} cases)`); continue; }
  const whole = fileKey(before) !== fileKey(after);
  if (whole) counted.push(`${name}: function, signature, activation or args changed (all ${before.cases.length} cases)`);
  const now = new Map(after.cases.map((c) => [c.id, c]));
  for (const c of before.cases) {
    const n = now.get(c.id);
    if (!n) counted.push(`${name} ${c.id}: removed`);
    else if (!whole && caseKey(before, c) !== caseKey(after, n)) counted.push(`${name} ${c.id}: expected outcome, inputs or memory changed`);
  }
}

if (counted.length === 0) {
  console.log("No expected outcome changed and no case was removed: the usual review rules apply.");
  process.exit(0);
}
console.log(`${counted.length} change(s) that need both implementations:`);
for (const line of counted) console.log(`  ${line}`);
if (!pr) process.exit(0);

let maintainers;
try {
  maintainers = JSON.parse(git("show", `${main}:.github/MAINTAINERS.json`));
} catch {
  console.log("FAIL .github/MAINTAINERS.json is missing on main, so nobody can approve these changes yet");
  process.exit(1);
}
const [owner, repo] = process.env.GITHUB_REPOSITORY.split("/");
const reviews = [];
for (let page = 1; ; page++) {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${pr.number}/reviews?per_page=100&page=${page}`, {
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub API: ${res.status} ${await res.text()}`);
  const batch = await res.json();
  reviews.push(...batch);
  if (batch.length < 100) break;
}
// the latest approving or blocking review of each user, on the head commit
const latest = new Map();
for (const r of reviews) if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) latest.set(r.user.login.toLowerCase(), r);
const agreed = new Set([pr.user.login.toLowerCase()]);
for (const [login, r] of latest) if (r.state === "APPROVED" && r.commit_id === head) agreed.add(login);

let missing = 0;
for (const side of maintainers.outcome_changes_need) {
  const people = (maintainers.sides[side]?.maintainers ?? []).map((m) => m.toLowerCase());
  const who = people.filter((m) => agreed.has(m));
  if (who.length) console.log(`ok   ${side}: ${who.join(", ")}`);
  else { missing++; console.log(`MISSING ${side}: an approval of the latest commit from one of ${people.join(", ") || "(no maintainer listed)"}`); }
}
process.exit(missing ? 1 : 0);
