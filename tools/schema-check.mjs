// Validates every vector file (each *.json at the repository root except the schema) against
// host-vectors.schema.json with Ajv (JSON Schema draft 2020-12, strict mode). tools/check.mjs applies the rules a
// schema cannot express; this checks the schema itself agrees with the files.
//
//   cd tools && npm ci --ignore-scripts && node schema-check.mjs

import Ajv2020 from "ajv/dist/2020.js";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const schema = JSON.parse(readFileSync(join(dir, "host-vectors.schema.json"), "utf8"));
// allowUnionTypes: the schema uses `"type": ["integer", "string"]` (limits), which strict mode otherwise refuses.
const ajv = new Ajv2020({ strict: true, allowUnionTypes: true, allErrors: true });
const validate = ajv.compile(schema);

let failed = false;
for (const name of readdirSync(dir).filter((n) => n.endsWith(".json") && n !== "host-vectors.schema.json").sort()) {
  const file = JSON.parse(readFileSync(join(dir, name), "utf8"));
  if (validate(file)) {
    console.log(`ok   ${name}`);
  } else {
    failed = true;
    console.log(`FAIL ${name}`);
    for (const e of validate.errors.slice(0, 20)) console.log(`     ${e.instancePath || "/"} ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
