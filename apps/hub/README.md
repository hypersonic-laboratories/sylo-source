# Hub (`@sylo/hub`)

The Hub's content and the tool that builds it: the souls, skills and app pages a person finds in the Hub, kept here and changed only by a
reviewed pull request (hub spec, `docs/specs/hub/v1.md`, rule 17). Nobody uploads to the Hub.

```
content/
  souls/<id>/    entry.json  body.txt  picture.webp  [story.webp]
  skills/<id>/   entry.json  body.md   picture.webp  [story.webp]  [references/<name>.md ...]
  apps/<id>/     entry.json  picture.webp  [story.webp]  [screenshots listed in entry.json]
  withdrawn.json every withdrawal ever made: [{ "hash", "entry", "why" }]
keys/<env>.json  the public keys a build of that environment pins (one or two, each with its generation)
seed/<env>/      head, index/<hash>, blob/<hash>: what each build of the apps and the edge carries (rule 19)
src/             the build tool and its tests
art/             the clay set's objects at 1024 px, and the twenty souls' pictures in art/souls/ (art/README.md says how they were made), so an object's picture is 512 px, a soul's picture 540 px and a story's card art 1344 by 944 px: sharp on a 3x phone
scripts/         the pictures (python3 -I scripts/pictures.py): each is an object of the app's own clay set from art/, and a story's card art is set from the same files
SIGNING.md       how a head is made and who holds the key
```

## What a person writes, and what the build writes

`entry.json` holds the members a person writes: `id` (its folder's name), `kind`, `version`, `title`, `subtitle`, `description`, `reviewed`,
`rank`, and by kind `tone` and `sample` (soul), `asks`, `uses`, `sites`, `needs`, and the optional `sitesTitle` and `browserNote` (skill), `app`, `reaches`,
`never`, `works`, `pictures` (screenshots) and the optional `category` and `icons` (app). Any entry may carry a `story`, `{ kicker, title, subtitle?, picture }`, which
is its card at the top of the Hub (hub spec, rule 26, hub 1.1); `icons` names one picture of the app's clay set (`apps/app/assets/clay`) for each ability, in order.

The build writes the rest and refuses a file that writes it by hand: `by` (always `Sylo`), `source`, every hash (`body`, `picture`, the
pictures and files of an entry), and an app's `abilities`, which it takes from the `says` of the actions of the app's namespace in the
catalogue, so a page can't promise what the tools don't do.

`reviewed` is the day a person at Sylo last read every line of the entry. Change it only when that is true, and bump `version` with any change
of a body, a picture or a member: a reader treats a body by its hash, and a routine keeps the hash it was signed with.

## The checks

`pnpm --filter @sylo/hub build` fails on anything a reader would skip:

- every rule of the spec for an entry, an index and a body, through the crypto core (`check_entry`, `check_index`), the same code a device runs;
- a skill's `uses`: every command is in the command catalogue (`packages/cli`), none is `task start`, `schedule create`, `schedule update` or a
  `skill` action but `skill inspect` (it reads another item as data and follows nothing), and its body names no command outside `uses` (a restricted run would refuse it at the step the person is waiting on);
- a skill's body and further files name no `--flag` that none of the commands in `uses` (nor those every run may call) takes: a skill says the job, and how a
  command is called is its own help, which `sylo skill read` prints after the body, so a flag that is renamed or removed fails the build instead of shipping;
- `needs` is exactly what its commands need: `browser` for any `browser` command, `mail`, `calendar`, `remote` for those namespaces;
- a skill lists no `sites`: it says the job, and the run goes where the job is (the member stays valid in the format, the build refuses it for the Hub's own skills);
- an app's code (its `bundle` and each earlier version's) passes `src/app-audit.ts`: no WebRTC, frame, declarative shadow tree, link hint, network code outside `sylo.net`, address, direct use of the host's channel, or obfuscation shape. It is a weak
  filter, not a wall (it reads text, so anything built at run time gets past it): the person who signs reads the code, and the host's engine is what holds an app once it runs ([apps-platform.md](../../docs/architecture/apps-platform.md), "Trust"). `build`, `check` and `sign` all run it;
- a picture is a WebP of at most 262144 bytes (a story's and a screenshot's at most 524288), and nothing in a folder goes unused;
- a story's text is one plain line within its limits, and an app's `icons` are names of the clay set, one for each ability.

An entry may carry `"waitsFor": ["<namespace>"]`. While the catalogue lacks that namespace, the build holds the entry out of the index and says
so; the day the namespace lands, the entry is in, checked as any other (an app's abilities written from its `says`). The `remote` namespace is in the catalogue (`ADDABLE_APPS`), so Remote
and the skills that need it are in the index; an entry that names a namespace the catalogue still lacks stays out.

## Commands

Run from `apps/hub` (`pnpm <command>`), with `--help` of none: a wrong command prints its usage.

| Command | Does |
|---|---|
| `build [--out dir]` | checks the content, writes `index/<hash>` and `blob/<hash>` (default `dist/publish`), prints the index hash |
| `check` | builds in memory, then checks every seed: `verify_head` (its expiry aside), the index by hash and rule 9, every entry, every blob, and that the app's and the edge's bundles of it are current. A seed is a copy of a published head (rule 19), so it need not sign the index the content builds now: a content change needs no signature in its pull request |
| `keygen`, `sign` | the offline steps: [SIGNING.md](SIGNING.md) |
| `seed --env <env> [--pull]` | makes the environment's seed (and the app's bundle of it) from a folder, or with `--pull` from the published live head, its index and its blobs, each checked as a reader checks them |
| `signer` | the signing service of the signer host (`src/signer/`, `host/`): `serve`, `once --env <env>`, `--version`; it runs under `hub-signer.service` and never by hand with a key |
| `mirror --to <dir> [--check]` | writes the public source mirror of the catalogue into `<dir>`, a checkout of `sylo-hub-source` (see "The public mirror"); with `--check` it writes nothing and fails when `<dir>` lacks a version or holds other bytes |
| `bundle --env <env>` | remakes the app's copy of the seed (`apps/app/src/features/hub/seed/<env>.seed`: the pinned keys, the head, the index and the blobs); `seed` does it too, and `pnpm test` fails on a copy that has drifted |

`pnpm test` (vitest project `hub (node)`) runs the tool's tests and checks that the committed seeds pass `verify_head` (expiry aside) and that the bundles of them are current.

## The public mirror

Every entry's signed `source` is the folder of its version in the public repository [`sylo-hub-source`](https://github.com/hypersonic-laboratories/sylo-hub-source):
`https://github.com/hypersonic-laboratories/sylo-hub-source/tree/main/<skills|souls|apps>/<id>/v<version>`. "See full source" in the Hub opens it (the app opens out only
for an address in the mirror), so the link shows the version a person holds. A folder holds the `entry.json` and every file of the entry's folder here, named as they
are named here, which are the files the entry's hashes cover (body, code and manifest, pictures), byte for byte; `catalogue.json` at the root lists every published version
with the SHA-256 of each of its files.

A folder is written once, while its version is current, and never again. `mirror-record.json` is the record of that: every version published, with the hash of each of its
files. It only grows. `pnpm mirror --record` adds the versions the catalogue holds that the record lacks (and refuses to change one in it), and `pnpm test` and `pnpm check`
fail when a version is not in the record, or is in it with other bytes: **a change to a published entry needs a new `version`**, and that fails a pull request instead of
failing the sync after the merge. An app's earlier version is not planned again when the record has it: it is only checked, by hash, to be there.

`pnpm mirror --to <checkout>` writes each version the checks let through (scanned, and the same bytes as the record) and holds the others back alone, each with its reason,
ending with status 3 once the rest are written. The scan (`src/mirror-scan.ts`) is a tripwire: keys, tokens, hex ids and other long secrets, emails, private, staging and
internal hosts, machine paths, EXIF or XMP in a picture, anything that is neither text nor WebP; a picture's bytes are read as text too. The judgement the scan cannot make (a real person's details drawn in a screenshot, an internal note) is the Audit model's: `tools/src/hub-mirror-audit.ts` shows it every file of a version, pictures included, and `sync` refuses the run, before anything is pushed, when it holds a version back or cannot read one (it runs when `OPENROUTER_API_KEY` is in the environment and says so when it is not; `tools/ci/hub-mirror.sh audit` reads the whole mirror). `tools/ci/hub-mirror.sh sync` is
that step as a pull request on the mirror, merged; `tools/ci/hub-mirror.sh verify` compares the mirror's `main` with the catalogue. The signed seed ships with the builds of
`main`, so a signed address is live when a change merges: the `hub-mirror` job of `.github/workflows/deploy.yml` runs `sync` after ci on a push to `main` that changed the Hub (its
content, tool or seeds), with the mirror's deploy key (a push to the mirror's `main`, no pull request; `tools/ci/hub-mirror.sh` says how), then `verify`, then `links`, which asks GitHub for every
source address in the seeds and fails, naming each, on one that does not answer 200. Without the deploy key, a person with a token for the mirror runs `HUB_MIRROR_TOKEN=... bash tools/ci/hub-mirror.sh sync`
(a pull request on the mirror, merged). On 2026-11-06 the sixteen newer Souls and the four Souls' newer versions were not on the mirror, so twenty "See full source" links were a 404; `sync` published
them. `pnpm test` holds the other half: every address a seed ships is a folder of `mirror-record.json`, which is what `sync` publishes.

## Before production

The `reviewed` dates in the staging seed (2026-10-23, and 2026-11-05 for the sixteen newer Souls) were written when the entries were made, not by a person who then read every line. They are unconfirmed:
the app does not show them, and a person at Sylo reads each entry and confirms or changes its date (a new `version`, a new publication) before any production head
is signed.


This is a precondition for running apps on Android, the web and the desktop app in production: those engines run an app only when its entry carries a `reviewed` day (`apps/app/src/features/apps-host/surface.ts`),
so until the dates are confirmed the flag means "came from the signed Hub", not "a person read it".
