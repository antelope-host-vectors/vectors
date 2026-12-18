# Using and changing the vectors

The format (draft 1), the outcomes, the source kinds and the rules for runners are in [`README.md`](README.md); the
JSON Schema is [`host-vectors.schema.json`](host-vectors.schema.json). This page is about who runs the files, how a
node takes them in, and how they change.

Two nodes that disagree on any of these inputs would split a chain, so each implementation runs every file on every
execution engine it ships.

## Which node runs which file

| File | antelope-rust | Spring |
|---|---|---|
| [`mldsa_verify.json`](mldsa_verify.json) | all pass | all pass |
| [`ed25519_verify.json`](ed25519_verify.json) | all pass | all pass |
| [`fndsa_verify.json`](fndsa_verify.json) | all pass | not implemented |
| [`lms_verify.json`](lms_verify.json) | all pass | not implemented |
| [`bip340_verify.json`](bip340_verify.json) | all pass | not implemented |
| [`ed25519_verify_batch.json`](ed25519_verify_batch.json) | all pass | not implemented |

"all pass" means the node runs every case of the file and gets the expected outcome. "not implemented" means the node
has no such host function, so nothing in the file is confirmed by it.

| Side | Runner | Engines |
|---|---|---|
| [antelope-rust](https://github.com/eosrio/antelope-rust) | `crates/core/antelope-chain/tests/host_vectors.rs` | wasmi, winch, cranelift |
| Spring ([alcor-chain](https://github.com/boni1000/alcor-chain/tree/mldsa-verify)) | `unittests/host_vectors_tests.cpp` | eos-vm, eos-vm-jit, eos-vm-oc |

**Observed cases.** A case whose source is `observed` records what one node does. Once a second implementation gives
the same outcome, it can move to another kind.

**One-node files.** A file may describe a function that only one node implements, for example one proposed for a chain
but not yet in the other node. It belongs here all the same: the other node can take it in when it adds the function.
Until then, its `observed` cases describe one implementation only. A file in this repository is not a decision to put
its function on any chain; that stays with each chain.

## Using the files in a node

1. Copy the vector files and the schema into the node's test data at a release tag of this repository.
2. Check each file against `SHA256SUMS` from that tag, in the node's own test, and record the tag.
3. Run every case as a real contract call, on every engine the node ships (rules in `README.md`).

Nothing is downloaded while tests run.

## Changing the files

These rules are the ones in `README.md`; this repository enforces them.

- **Adding a case** is allowed at any time. Its `id` is never reused for a different case.
- **Changing a case's expected outcome** is a consensus change. Every implementation side in
  [`.github/MAINTAINERS.json`](.github/MAINTAINERS.json) (`outcome_changes_need`) must agree, and the case keeps its
  `id`.
- **Removing a case** needs a reason in the pull request, and the same agreement.
- In a one-node file, the other side's approval is a review against the standard, the generators and the oracles,
  not a run.

How it is enforced:
- Every pull request needs a code owner's review ([`.github/CODEOWNERS`](.github/CODEOWNERS)). With one owner per
  implementation, a change from one side is reviewed by the other.
- The `outcome-guard` check lists every case whose outcome, inputs or memory changed, and every case removed, since the
  pull request left `main`. If there is any, it passes only when each required side has a maintainer who approved the
  latest commit or who opened the pull request. It uses `main`'s copy of the script and of `.github/MAINTAINERS.json`,
  so a pull request can't change who has to agree to it.
- The `check` workflow, on Node 26.4.0:
  - applies the format rules and checks `SHA256SUMS` (`tools/check.mjs`, no dependencies);
  - validates the files against the JSON Schema with Ajv (`tools/schema-check.mjs`);
  - regenerates every generated file and compares it byte for byte (the list is in `.github/workflows/check.yml`);
  - re-checks `mldsa_verify.json` against its oracle, `@noble/post-quantum` (`tools/mldsa-oracle/verify.mjs`).

After changing a file, run `node tools/check.mjs --sums` and commit the new `SHA256SUMS` with it.

## Generators

- **`tools/host-vectors/`** (eosrio): `gen_ed25519.mjs`, `gen_ed25519_batch.mjs`, `gen_bip340.mjs` and `gen_lms.mjs`
  write the file of the same function.
  - They need no dependency and no network: only `node:crypto` and `node:fs`, fixed seeds, and the output path as the
    only argument. `node tools/host-vectors/gen_lms.mjs /tmp/lms_verify.json`, for example.
  - `gen_ed25519.mjs` implements RFC 8032 itself and cross-checks its signatures against the runtime's built-in
    Ed25519. Its `builtin-verifier:accept` tags record inputs that built-in verifier accepts, so they depend on the
    runtime: Bun 1.4.5 (BoringSSL) and Node 26.4.0 (OpenSSL) give the same bytes and 7 such tags; Node 26.13.1 rejects
    all 7 inputs and writes none. CI pins Node 26.4.0 for that reason. The expected outcomes don't depend on it.
- **`tools/mldsa-oracle/gen.mjs`** writes the 60-case ML-DSA oracle corpus (keys and signatures from fixed seeds) with
  `@noble/post-quantum` 0.7.1. `mldsa_verify.json` holds those 60 cases, plus 11 host-boundary cases from the nodes.
- **`fndsa_verify.json`** has no generator here: its signature cases come from the `fn-dsa` 0.4.0 Rust crate through
  antelope-crypto, and are `observed` until a second implementation confirms them.

## Releases

Tags are `vMAJOR.MINOR.PATCH`. A release that changes any expected outcome is a major version, and the release notes
list the cases.

## Maintainers

See [`.github/MAINTAINERS.json`](.github/MAINTAINERS.json): one or more maintainers per implementation, and the chain
side for Alcor, whose genesis host functions these files describe.

## Licence

MIT, see [`LICENSE`](LICENSE).
