// Re-checks mldsa_verify.json against the oracle it was made with, @noble/post-quantum (the version pinned
// in package-lock.json), independent of any node:
//   * every case whose source is an `oracle`: the expected result must be 0 exactly when noble's verify accepts;
//   * every `rule` case (messages over the size limit): noble must accept the signature, and the expected result
//     must still be -1, so it is the limit that decides.
// Cases with explicit pointers or their own memory test the host boundary, which only a node can run; they are
// skipped here.
//
//   cd tools/mldsa-oracle && npm ci --ignore-scripts && node verify.mjs [path/to/mldsa_verify.json]

import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = process.argv[2] ?? fileURLToPath(new URL("../../mldsa_verify.json", import.meta.url));
const f = JSON.parse(readFileSync(path, "utf8"));
const noble = JSON.parse(readFileSync(fileURLToPath(new URL("node_modules/@noble/post-quantum/package.json", import.meta.url)), "utf8")).version;

const fromHex = (h) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
function bytes(v) {
  if ("hex" in v) return fromHex(v.hex);
  if ("blob" in v) return fromHex(f.blobs[v.blob]);
  if ("repeat" in v) return new Uint8Array(v.repeat.count).fill(parseInt(v.repeat.byte, 16));
  if ("concat" in v) {
    const parts = v.concat.map(bytes);
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  throw new Error(`unknown byte string form ${Object.keys(v)}`);
}

const byKeySize = { 1312: ml_dsa44, 1952: ml_dsa65, 2592: ml_dsa87 };
const maxMessage = Number(f.limits?.max_message_size ?? 65536);
const counts = { oracle: 0, rule: 0, skipped: 0 };
let failed = 0;

for (const c of f.cases) {
  const kind = f.sources[c.source].kind;
  if (kind !== "oracle" && kind !== "rule") continue;
  if ("memory" in c || Object.values(c.inputs).some((s) => "ptr" in s)) { counts.skipped++; continue; }
  const [msg, ctx, sig, pub] = ["msg", "ctx", "sig", "pub"].map((a) => bytes(c.inputs[a].data));
  const dsa = byKeySize[pub.length];
  let valid = false;
  try { valid = Boolean(dsa) && ctx.length <= 255 && dsa.verify(sig, msg, pub, { context: ctx }); } catch { valid = false; }
  const expected = Number(c.expect.return);
  let ok;
  if (kind === "oracle") ok = msg.length <= maxMessage && expected === (valid ? 0 : -1);
  else ok = msg.length > maxMessage && valid && expected === -1;
  counts[kind]++;
  if (!ok) {
    failed++;
    console.log(`FAIL ${c.id} (${kind}): noble ${valid ? "accepts" : "rejects"}, message ${msg.length} bytes, expected ${expected}`);
  }
}
console.log(`@noble/post-quantum ${noble}: ${counts.oracle} oracle and ${counts.rule} rule cases checked, ` +
            `${counts.skipped} host-boundary cases skipped, ${failed} failed`);
process.exit(failed || counts.oracle === 0 ? 1 : 0);
