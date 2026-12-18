// Checks every vector file (each `*.json` at the repository root except host-vectors.schema.json) without any
// dependency:
//   * the rules of README.md that a JSON Schema cannot express (unique ids, every blob and source name resolves,
//     inputs match the declared arguments, span forms, an `other` trap has a note, ...);
//   * the same field-by-field structure as host-vectors.schema.json, so a file that passes here and fails the
//     schema check (tools/schema-check.mjs) points at a difference between the two;
//   * SHA256SUMS lists README.md, the schema and every vector file with its current hash, and nothing else.
//
//   node tools/check.mjs            check
//   node tools/check.mjs --sums     rewrite SHA256SUMS from the current files (then review the diff)

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = root;

class VectorError extends Error {}
const fail = (where, what) => { throw new VectorError(`${where}: ${what}`); };
const need = (ok, where, what) => { if (!ok) fail(where, what); };

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isInt = (v) => Number.isSafeInteger(v);
const HEX = /^([0-9a-f]{2})*$/;
const NAME = /^[A-Za-z0-9_.-]+$/;
const ARG = /^[a-z][a-z0-9_]*$/;
const ID = /^[a-z0-9][a-z0-9_./-]*$/;
const DEC = /^-?[0-9]+$/;

function keys(o, where, allowed, required = []) {
  need(isObject(o), where, "must be an object");
  for (const k of Object.keys(o)) need(allowed.includes(k), where, `unknown field "${k}"`);
  for (const k of required) need(k in o, where, `missing field "${k}"`);
}

function hex(v, where) {
  need(typeof v === "string" && HEX.test(v), where, "not lowercase hex of even length");
  return v.length / 2;
}

// the length of a byte string, checking its form
function bytesLen(v, blobs, where) {
  need(isObject(v) && Object.keys(v).length === 1, where, "a byte string has exactly one of hex, blob, repeat, concat");
  const [form] = Object.keys(v);
  if (form === "hex") return hex(v.hex, `${where}.hex`);
  if (form === "blob") {
    need(typeof v.blob === "string" && v.blob in blobs, where, `unknown blob "${v.blob}"`);
    return blobs[v.blob];
  }
  if (form === "repeat") {
    keys(v.repeat, `${where}.repeat`, ["byte", "count"], ["byte", "count"]);
    need(typeof v.repeat.byte === "string" && /^[0-9a-f]{2}$/.test(v.repeat.byte), `${where}.repeat.byte`, "must be one lowercase hex byte");
    need(isInt(v.repeat.count) && v.repeat.count >= 0, `${where}.repeat.count`, "must be an integer >= 0");
    return v.repeat.count;
  }
  if (form === "concat") {
    need(Array.isArray(v.concat) && v.concat.length >= 2, `${where}.concat`, "needs at least two parts");
    return v.concat.reduce((n, p, i) => n + bytesLen(p, blobs, `${where}.concat[${i}]`), 0);
  }
  fail(where, `unknown byte string form "${form}"`);
}

function memory(v, where) {
  if (v === "none") return null;
  keys(v, where, ["pages"], ["pages"]);
  need(isInt(v.pages) && v.pages >= 1 && v.pages <= 528, `${where}.pages`, "must be 1 to 528");
  return v.pages;
}

const number = (v, where) => {
  need(isInt(v) || (typeof v === "string" && DEC.test(v)), where, "must be an integer or a decimal string");
  return BigInt(v);
};

function checkFile(name, text) {
  const where = name;
  let f;
  try { f = JSON.parse(text); } catch (e) { fail(where, `not JSON: ${e.message}`); }
  keys(f, where, ["$schema", "schema_version", "function", "module", "signature", "activation", "args", "memory",
                  "limits", "blobs", "sources", "cases"],
       ["schema_version", "function", "signature", "activation", "args", "memory", "sources", "cases"]);
  need(f.schema_version === 1, where, "schema_version: only version 1 is known");
  need(typeof f.function === "string" && ARG.test(f.function), where, "function: bad name");
  need(name === `${f.function}.json`, where, `the file must be named after its function (${f.function}.json)`);
  if ("module" in f) need(typeof f.module === "string", where, "module: must be a string");

  keys(f.signature, `${where}.signature`, ["params", "result"], ["params", "result"]);
  need(Array.isArray(f.signature.params) && f.signature.params.every((p) => p === "i32" || p === "i64"),
       `${where}.signature.params`, "i32 or i64 only");
  need(f.signature.result === null || f.signature.result === "i32" || f.signature.result === "i64",
       `${where}.signature.result`, "i32, i64 or null");

  const act = f.activation;
  need(isObject(act), `${where}.activation`, "must be an object");
  if (act.kind === "protocol_feature") {
    keys(act, `${where}.activation`, ["kind", "feature_name", "feature_digest", "before"], ["kind", "feature_digest", "before"]);
    need(typeof act.feature_digest === "string" && /^[0-9a-f]{64}$/.test(act.feature_digest), `${where}.activation.feature_digest`, "must be 64 lowercase hex");
    need(act.before === "setcode_rejected", `${where}.activation.before`, "unknown value");
    if ("feature_name" in act) need(typeof act.feature_name === "string", `${where}.activation.feature_name`, "must be a string");
  } else {
    need(act.kind === "genesis", `${where}.activation.kind`, "protocol_feature or genesis");
    keys(act, `${where}.activation`, ["kind", "note"], ["kind"]);
  }

  need(Array.isArray(f.args) && f.args.length >= 1, `${where}.args`, "must be a non-empty array");
  const args = new Map();
  const params = [];
  for (const [i, a] of f.args.entries()) {
    keys(a, `${where}.args[${i}]`, ["name", "kind", "note"], ["name", "kind"]);
    need(typeof a.name === "string" && ARG.test(a.name), `${where}.args[${i}].name`, "bad name");
    need(!args.has(a.name), `${where}.args`, `"${a.name}" twice`);
    need(["span", "out_span", "i32", "i64"].includes(a.kind), `${where}.args.${a.name}`, `unknown kind "${a.kind}"`);
    args.set(a.name, a.kind);
    params.push(...(a.kind === "span" || a.kind === "out_span" ? ["i32", "i32"] : [a.kind]));
  }
  need(params.join() === f.signature.params.join(), `${where}.args`, `do not match signature.params (${params.join(" ")})`);

  const defaultMemory = memory(f.memory, `${where}.memory`);
  if ("limits" in f) {
    need(isObject(f.limits), `${where}.limits`, "must be an object");
    for (const [k, v] of Object.entries(f.limits)) need(isInt(v) || typeof v === "string", `${where}.limits.${k}`, "integer or string");
  }
  const blobs = {};
  if ("blobs" in f) {
    need(isObject(f.blobs), `${where}.blobs`, "must be an object");
    for (const [k, v] of Object.entries(f.blobs)) {
      need(NAME.test(k), `${where}.blobs`, `bad name "${k}"`);
      blobs[k] = hex(v, `${where}.blobs.${k}`);
    }
  }
  need(isObject(f.sources) && Object.keys(f.sources).length >= 1, `${where}.sources`, "must be a non-empty object");
  const sourceKind = {};
  for (const [k, s] of Object.entries(f.sources)) {
    need(NAME.test(k), `${where}.sources`, `bad name "${k}"`);
    keys(s, `${where}.sources.${k}`, ["kind", "ref"], ["kind", "ref"]);
    need(["standard", "oracle", "rule", "observed"].includes(s.kind), `${where}.sources.${k}.kind`, `unknown kind "${s.kind}"`);
    need(typeof s.ref === "string" && s.ref.length > 0, `${where}.sources.${k}.ref`, "must be a non-empty string");
    sourceKind[k] = s.kind;
  }

  need(Array.isArray(f.cases) && f.cases.length >= 1, `${where}.cases`, "must be a non-empty array");
  const ids = new Set();
  const count = {};
  const usedBlobs = new Set();
  for (const [i, c] of f.cases.entries()) {
    keys(c, `${where}.cases[${i}]`, ["id", "description", "tags", "memory", "inputs", "expect", "source"], ["id", "inputs", "expect", "source"]);
    const w = `${where} case ${c.id}`;
    need(typeof c.id === "string" && ID.test(c.id), `${where}.cases[${i}].id`, "bad id");
    need(!ids.has(c.id), w, "repeated id");
    ids.add(c.id);
    if ("description" in c) need(typeof c.description === "string", `${w}.description`, "must be a string");
    if ("tags" in c) {
      need(Array.isArray(c.tags) && c.tags.every((t) => typeof t === "string"), `${w}.tags`, "must be an array of strings");
      need(new Set(c.tags).size === c.tags.length, `${w}.tags`, "repeated tag");
    }
    need(typeof c.source === "string" && c.source in sourceKind, w, `unknown source "${c.source}"`);
    const pages = "memory" in c ? memory(c.memory, `${w}.memory`) : defaultMemory;

    need(isObject(c.inputs), `${w}.inputs`, "must be an object");
    for (const k of Object.keys(c.inputs)) need(args.has(k), `${w}.inputs`, `"${k}" is not an argument of the function`);
    for (const [arg, kind] of args) {
      need(arg in c.inputs, `${w}.inputs`, `argument "${arg}" missing`);
      const v = c.inputs[arg];
      const wa = `${w}.inputs.${arg}`;
      if (kind === "span" || kind === "out_span") {
        keys(v, wa, ["data", "ptr", "len"]);
        need("data" in v || ("ptr" in v && "len" in v), wa, "needs data, or ptr and len");
        need(!("len" in v) || "ptr" in v, wa, "len without ptr");
        for (const k of ["ptr", "len"]) if (k in v) need(isInt(v[k]) && v[k] >= 0 && v[k] <= 0xffffffff, `${wa}.${k}`, "not a u32");
        if ("data" in v) {
          const findBlobs = (b) => { if (b.blob) usedBlobs.add(b.blob); if (b.concat) b.concat.forEach(findBlobs); };
          bytesLen(v.data, blobs, `${wa}.data`);
          findBlobs(v.data);
        }
        if (!("ptr" in v)) need(pages !== null, wa, "a placed span needs memory");
      } else {
        keys(v, wa, ["value"], ["value"]);
        const n = number(v.value, `${wa}.value`);
        if (kind === "i32") need(n >= -(2n ** 31n) && n < 2n ** 32n, `${wa}.value`, "not an i32");
        else need(n >= -(2n ** 63n) && n < 2n ** 64n, `${wa}.value`, "not an i64");
      }
    }

    const e = c.expect;
    need(isObject(e), `${w}.expect`, "must be an object");
    if ("return" in e) {
      keys(e, `${w}.expect`, ["return", "outputs"], ["return"]);
      need(f.signature.result !== null, `${w}.expect`, "a function without a result cannot return a value");
      number(e.return, `${w}.expect.return`);
      if ("outputs" in e) {
        need(isObject(e.outputs), `${w}.expect.outputs`, "must be an object");
        for (const [k, v] of Object.entries(e.outputs)) {
          need(args.get(k) === "out_span", `${w}.expect.outputs`, `"${k}" is not an out_span argument`);
          hex(v, `${w}.expect.outputs.${k}`);
        }
      }
    } else {
      keys(e, `${w}.expect`, ["trap", "note"], ["trap"]);
      need(["access_violation", "aliasing", "other"].includes(e.trap), `${w}.expect.trap`, `unknown kind "${e.trap}"`);
      if (e.trap === "other") need(typeof e.note === "string" && e.note.length > 0, `${w}.expect`, "a trap of kind other needs a note");
      if ("note" in e) need(typeof e.note === "string", `${w}.expect.note`, "must be a string");
    }
    count[sourceKind[c.source]] = (count[sourceKind[c.source]] ?? 0) + 1;
  }
  const unused = Object.keys(blobs).filter((b) => !usedBlobs.has(b));
  return { cases: f.cases.length, count, unused };
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
// The normative files: the format description, the schema and the vector files, all at the root.
const files = readdirSync(dir).filter((n) => n === "README.md" || n.endsWith(".json")).sort();
const sums = files.map((n) => `${sha256(readFileSync(join(dir, n)))}  ${n}`).join("\n") + "\n";

if (process.argv.includes("--sums")) {
  writeFileSync(join(root, "SHA256SUMS"), sums);
  console.log("SHA256SUMS written");
  process.exit(0);
}

let failed = false;
for (const n of files.filter((n) => n.endsWith(".json") && n !== "host-vectors.schema.json")) {
  try {
    const r = checkFile(n, readFileSync(join(dir, n), "utf8"));
    console.log(`ok   ${n}: ${r.cases} cases (${Object.entries(r.count).map(([k, v]) => `${k} ${v}`).join(", ")})`);
    if (r.unused.length) console.log(`     note: blobs no case uses: ${r.unused.join(", ")}`);
  } catch (e) {
    if (!(e instanceof VectorError)) throw e;
    console.log(`FAIL ${e.message}`);
    failed = true;
  }
}
let listed = "";
try { listed = readFileSync(join(root, "SHA256SUMS"), "utf8"); } catch { /* reported below */ }
if (listed === sums) {
  console.log(`ok   SHA256SUMS: ${files.length} files`);
} else {
  console.log("FAIL SHA256SUMS does not match README.md, the schema and the vector files (run node tools/check.mjs --sums and review the diff)");
  failed = true;
}
process.exit(failed ? 1 : 0);
