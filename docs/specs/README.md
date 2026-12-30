# Specs

Specs are the contracts between the parts of Sylo that are built, deployed or stored apart: the client protocol, the crypto objects, the
edge-to-backend API, the command definitions, device hosts, the browser box, connectors, key release. They are written before the code that implements them. When
code and spec disagree, the spec says which one is wrong; if the spec is wrong, it is fixed first.

## Layout

```text
docs/specs/
  README.md                         this file: process, versions, the vector format
  TEMPLATE.md                       start a spec from this
  vectors.schema.json               JSON Schema of the vector files
  <subject>/v<major>.md             the spec, one file per major version
  <subject>/v<major>.vectors.json   its test vectors
  <subject>/v<major>.part<n>.vectors.json   the same file's later parts, when it is written in parts
```

- `<subject>` is kebab-case and names what the spec fixes (`client-protocol`, `crypto-objects`, `base64url`), never a ticket, plan or milestone ID.
- `base64url/` is the worked example: a small real contract whose vectors both the TypeScript and the Rust harness run.

The specs so far:

| Spec | What it fixes |
|---|---|
| [`base64url`](base64url/v1.md) | Bytes as text, for every spec that carries bytes in JSON |
| [`client-protocol`](client-protocol/v1.md) | What a client and your Sylo say over a WebSocket |
| [`crypto-objects`](crypto-objects/v1.md) | Keys, envelopes, bundles, intents and approvals |
| [`backend-api`](backend-api/v1.md) | What your Sylo and the apps ask the backend |
| [`commands`](commands/v1.md) | Command definitions, help pages, refusals and errors |
| [`device-host`](device-host/v1.md) | What your Sylo asks a device host, such as the Mac, to do, and how the host decides whether it runs |
| [`browser-box`](browser-box/v1.md) | What your Sylo asks its own browser box to do: the connection and its secret, the ops, the observation of a page and its refs, a page read in a context of its own, the logins moved in and out, the views and the codes |
| [`connectors`](connectors/v1.md) | Providers, the sealed records of the person's connected accounts, and how an account is connected, used and removed |
| [`key-release`](key-release/v1.md) | How a routine's or task's keys reach your Sylo while every device sleeps: the key-release Worker's keys, schedules, budgets, the inactivity rule and what your Sylo asks it |
| [`apps`](apps/v1.md) | Sylo's own apps: their ids, the registry a build ships, the person's record of where each sits, and how an app's commands reach your Sylo |
| [`hub`](hub/v1.md) | The Hub's signed catalogue of souls, skills and apps: the head, the index, bodies by hash, publishing, the seed, withdrawals, and skills at run time |
| [`bundle`](bundle/v1.md) | One folder layout for an app, a skill or a soul: the manifest, the files and limits of each kind, nav glyphs, the zip container, the app API table and the check that refuses a bad bundle |
| [`pairing-code`](pairing-code/v1.md) | The short code a new device or a browser joins by: its characters, its check, its links and the page behind them |
| [`home`](home/v1.md) | Your Sylo on the person's own computer: the tunnel to its relay, the channels the relay carries end to end, the online state, the mailbox while the computer is away, the gateway for paid calls, the keeper's local routes and the home's record store |
| [`people`](people/v1.md) | How one person's Sylo meets another's: blocks, reports about a person and their review, standing, the terms record, invites, the invite link and its keys bound to the inviter, the person record, contacts and who pins them, the route between two Sylos with its checks and limits, the lists a Sylo keeps for it, signed evidence in a report, and the names later phases build on |
| [`chats`](chats/v1.md) | People writing to each other, two or a group of up to 20: the chat's own object, a group's signed log of who is in it and who is an admin, who gets a pass, how a message is ordered and stored, how each person's keys get in and change after a lock-out, what a device checks before it shows a line, bells, bounds, a computer's and a browser's part, and what holds and what doesn't |

## Writing a spec

1. Copy `TEMPLATE.md` to `<subject>/v1.md`, with status `draft` and version `1.0`.
2. Write the contract so that two people implementing it apart produce the same bytes and refuse the same inputs. Number the rules, so reviews and
   case descriptions can cite them. Every refusal has an error code, and when several could apply, the spec says which one is reported.
3. Name the operations the vectors exercise, with their inputs, outputs and errors, using the names the vector file uses.
4. Say what an implementation does with what it doesn't know: unknown members, values, message types, versions. These are the spec's extension points.
   Without them, every later addition is a breaking change.
5. Write the vectors (below).
6. The spec, its vectors and the implementations that run them land in the same PR once code exists. A spec may land on its own before any code.

## Review

A spec PR is reviewed like code, against these questions:

- Could two implementations written apart from this text disagree on any input? An ambiguity is a bug.
- Is every refusal an error code in the table, with a fixed order when several apply?
- Do the vectors cover every operation and every error code, with the edges and, for anything signed or sealed, tampered inputs?
- Does the version change match the change (below)?
- Are the security considerations real: who controls which input, and what is refused rather than repaired?

Specs about keys, sealing, intents, approvals or key release list what needs a closer look under `For the security pass` in their PR, like
any deep-gated change.

## Status

Each major version has one status, in its header:

- **draft**: being written. Its text and vectors change freely, and its version number stays the same. Only tests and staging rely on a draft;
  a production build speaks only accepted versions.
- **accepted**: the contract. It changes only as the version rules below allow. A version becomes accepted in a reviewed PR that changes its status
  line.
- **superseded**: a newer major version is accepted. The header names it. The text and vectors stay unchanged for as long as any supported client or
  any stored data still uses this version (for stored crypto objects, possibly for good), and every implementation that still reads it keeps running
  its vectors. When nothing uses it any more, a PR that says so deletes its files.

## Versions

Versions are `major.minor`, starting at `1.0`. The major version names the files (`v2.md`, `v2.vectors.json`); the vector file's `version` member
holds both numbers.

- **Breaking: the next major version** (`1.4` to `2.0`). An implementation of the old version can fail against the new one, its peers or its stored
  data. For example: a byte layout, field, type or meaning changes; something is removed or renamed; an input once accepted is refused, or one once
  refused is accepted; an error code changes; something new appears where the old version gave no rule for unknowns; an existing case changes or is
  removed.
- **Additive: the next minor version** (`1.4` to `1.5`). Only what the old version's extension points already allow, so every old implementation still
  conforms. For example: a new optional member where readers ignore unknown members, a new message type that peers are told to skip, a new operation.
- **Editorial: no new version.** Wording and examples that change no behaviour, and new cases for behaviour the text already required.

How the vectors move with the version:

- A breaking change starts a new major version. Copy `vN.md` and `vN.vectors.json` to `vN+1`, mark the copy draft, and change both in the same PR. The
  old files stay as they were.
- A minor change edits its major version's files: the header and the vector file's `version` go up, the change log gets a row, and new cases are
  added. Existing cases stay exactly as they are. Two specs have left this for their later changes: see the client protocol and "A spec nobody
  negotiates", below.
- Once a version is accepted, its existing cases never change. If one turns out to be wrong, the fix is a breaking change: the implementations that
  passed it do the wrong thing too.
- The PR that changes a spec's behaviour also changes its vectors and every implementation in the repository that runs them, so `main` never holds an
  implementation that fails its own spec's vectors.

**Claim rule numbers before you write them.** Two branches that each take a spec's next rule numbers collide when the first one merges. Before you
write them into a spec, claim them in the pinned issue
[Version claims](https://github.com/hypersonic-laboratories/sylo-cloud/issues/498): one comment naming the spec, the rule numbers and your branch or
PR. The next free one is one more than the highest taken there. A claim that never lands leaves a gap, which is fine. Minor versions are no longer
claimed: nothing below takes one in landing order any more.

**The client protocol's minors are closed.** A client-protocol minor means "this client knows every frame, member and value of every minor at or below
N": the server sends a minor's additions to every connection whose `hello.minor` is at least N, and a client refuses a whole frame with a member it
doesn't know (client protocol, rules 4 and 10). Clients are built from `main` at every merge, so a number was only right when it landed strictly above
`main`'s top, which no branch can know while it is written, and every additive PR collided with the one before it. The numbering therefore stopped at
`CAPS_MINOR` (`packages/protocol/src/client/caps.ts`), the last line of [`client-protocol/v1.minors.json`](client-protocol/v1.minors.json) (its
`closed` member names it). `hello.minor`, `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's `SERVER_MINOR` are that number for good; every gate that
took a minor before it keeps working unchanged.

A change to the client protocol's wire takes a **capability** instead, a name and no number:

1. Add `name: { what: "<one line> (#PR)" }` to `CAPS` in `caps.ts`, in its sorted place, on one line. Names match `^[a-z][a-z0-9_]{0,31}$`.
2. Gate the code on `speaks(speech, "name")`: the edge's `speechOf(socket)`, the codec's `Speech`, the client session's `speech`. A client says the names
   its build has code for in `hello.caps`, the server answers with the ones it knows in `welcome.caps`, and a connection speaks a capability exactly
   when it is named there.
3. Lower the capability's frames, members and values for a connection that does not speak it in `CAP_LOWERINGS` (`frames.ts`), the one place the encoder
   enforces it, and refuse them from such a connection in `CAP_CLIENT_CHECKS` (`codec.ts`).
4. Add `client-protocol/changes/<name>.md` (see [`client-protocol/changes/README.md`](client-protocol/changes/README.md)) in place of a changelog row, and
   amend the rules it touches in place, saying "on a connection that speaks `name`".

A client-protocol change that changes no wire takes no name: only a `changes/<slug>.md` file. `tools/src/ci/ledger.ts` fails a PR whose `caps.ts` drops or
edits an entry line `main` holds, so a capability never changes meaning, is never renamed and never goes; two PRs that add names collide only if they add
them in the same gap of the sorted list, where both lines stay and nothing is renumbered. `packages/protocol/src/client/minors.test.ts` and `caps.test.ts`
check the ledger, the registry and the spec on the PR's merge with `main`.

**A spec nobody negotiates** has a version no peer sends or reads (today the commands and device-host specs; any other spec may adopt this the same way). Its header and
its change log stop at their current last row, with one line under the table pointing at the spec's `changes/` folder, and each later change is a file
`docs/specs/<subject>/changes/<slug>.md`: the slug is kebab-case and unique; the first line is `# <title>`, then `- **PR:** #n`, then
`- **Rules:** ...`, then the text a change log row would have held. Text that said "from version 1.N" says "from change `<slug>`". A test fails a change
log row above the last one.

## Vector files

One JSON file per major version, `<subject>/v<major>.vectors.json`, described by `vectors.schema.json` (editors that read `$schema` check a file as
it's written). Two cases from the example:

```json
{
  "$schema": "../vectors.schema.json",
  "spec": "base64url",
  "version": "1.0",
  "cases": [
    {
      "id": "encode-one-byte",
      "description": "A final group of one byte writes two characters and no padding",
      "operation": "encode",
      "inputs": { "bytes": { "hex": "66" } },
      "expected": { "text": "Zg" }
    },
    {
      "id": "decode-padding-refused",
      "description": "Padding is not part of the alphabet",
      "operation": "decode",
      "inputs": { "text": "Zg==" },
      "error": "invalid_character"
    }
  ]
}
```

| File member | Holds |
|---|---|
| `$schema` | Optional: `../vectors.schema.json` |
| `spec` | The subject, the same as the directory name |
| `version` | `major.minor`; the major version matches the file name |
| `cases` | One or more cases |

**A file written in parts.** Biome refuses a vector file over 16 MiB, so a file that grows towards it is written in parts: part 1 keeps the name
`v<major>.vectors.json` and part n is `v<major>.part<n>.vectors.json`, from 2 on, with no gap. Each part is a vector file of its own (the same
`spec` and `version`, one or more cases), and the file is its parts' cases joined in that order, so a case id is unique across all of them. The
parts are cut at fixed places in the order the generator writes the cases, never by size as it changes, so a case stays in the part it was written
to; new cases go to the last part, and a new part starts when that one nears its budget. `packages/vectors/src/parts.test.ts` holds each part to
8 MiB, half the cap, so the next cut is seen coming. Today `crypto-objects/v1` is written in three parts.

| Case member | Holds |
|---|---|
| `id` | kebab-case, unique in the file; test reports show it |
| `description` | One sentence: what the case checks |
| `operation` | The `snake_case` name of the spec operation it exercises |
| `inputs` | The operation's named inputs |
| `expected` | The named outputs the operation must produce, or else: |
| `error` | The `snake_case` code from the spec's error table that the operation must fail with |

A case has exactly one of `expected` and `error`. Values, at any depth inside `inputs` and `expected`:

- **Bytes** are `{"hex": "00ff"}`: lowercase hex of even length. An object whose only member is `hex` is always bytes. Bytes and text stay distinct
  because encodings such as canonical CBOR treat them as different types.
- **Text** is a JSON string of well-formed Unicode. Write invisible and non-ASCII characters as JSON escapes, so the case reads unambiguously.
- **Integers** are JSON integer literals within plus or minus 2^53 - 1, which every implementation reads exactly: no fraction, no exponent, no `-0`.
  Larger values, such as 64-bit counters, are written as the spec says, as decimal text or as bytes. There are no floating-point numbers.
- **Booleans**, **null**, **arrays** of values and **objects** of named values, nested as deep as needed.

Writing cases:

- Cover every operation and every error code, then the edges: empty input, boundaries, maximum sizes. For anything signed or sealed, add tampered
  inputs, with a changed byte in each part.
- Where an output is random, pin it through an input (a seed given to a test-only entry point) or check it by verifying rather than comparing bytes (a
  signature with a random nonce).
- A case checks one thing, and its description says which.

## Running the vectors

- **TypeScript:** `packages/vectors`. `parseVectorFile(text, spec, major)` checks a file and returns its cases, and takes a file written in parts
  as its parts' texts in order; `vectorFilePaths(spec, major)` gives the paths of its parts from the repository root (`VECTOR_FILE_PARTS` says how
  many each file has), `vectorFilePath(spec, major)` the first. It reads no files itself, so it runs in Node and in Workers tests alike; a test
  that imports a file as text imports every part.
  `packages/vectors/src/base64url.test.ts` runs one Vitest test per case, under `pnpm test`.
- **Rust:** `crypto/vectors`, the `sylo-vectors` crate. `load(spec, major)` reads and checks a file, with every part it has (`file_paths`), and
  `parse_parts` joins parts a test compiles in; `run(&file, check)` runs every case and reports
  every failure. `crypto/vectors/tests/base64url.rs` runs under `pnpm test:rust`.
- **Which runner runs which cases:** two claims files, `crypto/vectors/coverage.json` for the Rust core and its WebAssembly module, and
  `packages/vectors/coverage.json` for every TypeScript runner, wherever it lives (`packages/`, `apps/`, `tools/`). A claim names the runner after
  the code that runs the cases (`backend (apps/api)`), where it lives, a spec and the operations it runs, and lists case ids in `cases` only when it
  runs some of an operation's cases. A `pending` entry names cases no code runs yet, the package that will run them, and why.
- `crypto/vectors/tests/coverage.rs`, under `pnpm test:rust`, holds every vector file to both claims files: it fails when a case is claimed by no
  runner and isn't pending, when a claim names an operation or case the file lacks, and when a pending case is claimed. `--nocapture` prints the
  table of which cases run where.
- **Each runner checks its own claim:** its test selects the cases it runs by its own rule, and expects `claimedCases(coverage, runner, file)` from
  `@sylo/vectors/vectors` (the claims file imported as `@sylo/vectors/coverage.json`) to equal their ids, so a claim can't say more or less than
  the runner does. Its check handles each operation by name and fails on any operation it doesn't know, so nothing is skipped silently.
- Both loaders refuse a file that breaks the format, including what the schema can't express: a repeated case id, an integer written with a fraction
  or an exponent, text that isn't well-formed Unicode.

## Changing the format

The vector format is a contract between these files and the loaders. A change to it updates this README, `vectors.schema.json`, both loaders and their
tests, and every vector file, in one PR.
