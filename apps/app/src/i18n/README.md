# Translating the app

The app is written in English, Korean (한국어) and Spanish (Español). English is the source: its text is the message id, written inline where it is
used. Korean and Spanish live in PO catalogs, one per **area** and language, so lanes translating different areas never edit the same file.

- Product terms, and what each one is in every language: [`../locales/GLOSSARY.md`](../locales/GLOSSARY.md). Read it before writing a line, and add a term there when you meet a new one.
- Catalog map and compile: `lingui.config.ts` (the area lists), `src/i18n/catalog-<language>.ts` (merges every area of one language), `catalogs.ts` (brings a language in when it is first shown: the phones parse only the one a person sees, the web fetches Korean and Spanish as chunks of their own, `catalogs.web.ts`).
- The runtime: `src/i18n/index.ts` (`setLocale`), `Provider.tsx` (the language choice and the device's), `locales.ts` (which tags are which language).

## The areas

`pnpm i18n:extract` reads `src` and writes `src/locales/<language>/<area>.po` (then compiles `<area>.ts` beside it). A file belongs to the first of these
that lists its path; `core` is everything else in `src`. `mock/`, `dev/`, `locales/` and tests are never read.

| Area       | Paths under `src/`                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat`     | `features/{chat,sylo,call,calls,voice,sidechats,stickers}`, `app/(app)/chat`, `app/sylo`, `app/call.tsx`                                                                         |
| `mepedia`  | `features/{mepedia,ideas,library,things,today,feed}`, `app/(app)/{mepedia,ideas,things,today,feed}`, `app/library`, `app/idea.tsx`                             |
| `settings` | `features/{settings,vault,onboarding,pairing,keys,autonomy,privacy,unlock-log,web-device}`, `screens/(onboarding)`, `app/settings`, `app/pairing`                                    |
| `people`   | `features/people` (contacts, blocks, reports, invites, groups; a guard, `scripts/people-words.guard.test.ts`, fails any bare text there)                                         |
| `music`    | `apps/music`, `app/(app)/music`                                                                                                                                                       |
| `core`     | everything else: `ui`, `nav`, `i18n/words.ts`, `features/{hub,apps,routines,search,...}`, `app/(app)/{hub,drive,apps,remote}`, the other routes, shared hooks                     |

A message used in two areas is extracted into both and must read the same in both (the id is the English text, so it does: translate it once per catalog and
copy). A new area is a new entry in `lingui.config.ts`, in each `catalog-<language>.ts` and in `AREAS` in `i18n.test.ts`.

## The workflow for one area

1. Branch `lane/app-i18n-<area>` and read the glossary.
2. `node scripts/i18n-codemod.mjs src/features/<folder> ...` (a dry run: it lists what it would change and what it leaves to you). `--write` applies it.
   It wraps JSX text in `<Trans>`, the word props (`title`, `label`, `placeholder`, `accessibilityLabel`, `accessibilityHint`, `subtitle`, `message`,
   `description`, `confirmLabel`, `hint`, `note`, `detail`, ...) in `t`, adds the imports, and puts `useLanguageUpdates()` in the component that now reads `t`.
3. Do by hand what its report lists (see below), then `pnpm format`.
4. `pnpm i18n:extract` adds the new messages to every language's `<area>.po` with an empty translation.
5. Fill the Korean and Spanish. `pnpm test` fails while any message of an area is empty, has a stale entry or changes a `{placeholder}`.
6. `pnpm lint:copy` reads the Korean and Spanish catalogs too (see "Copy rules").
7. Look at the screen in each language at phone and desktop width, in the web and on Android (AGENTS.md "Every user-facing change").

### What the codemod leaves to you

| It reports  | Do this                                                                                                                                                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `constant`  | A word in an object or array at module level is evaluated at import, before any language is chosen, so it would stay English. Make the constant a function (`const title = () => t\`Hub\``) and call it where it is drawn. |
| `template`  | A template string or a sentence with a call in it. Name the values: `const name = ...; t\`Hello ${name}\``. A plural is `plural(n, { one: "# card", other: "# cards" })`, never `n === 1 ?`. |
| `compared`  | Code compares against this English (`size === "Large"`, a map key, a route). Keep the value English and add a display twin that returns the translated word (`avatarSizeWord`, `levelWord` in `features/settings/words.ts`). |
| `outside`   | `t` runs where no component draws it. The screen that shows it must call `useLanguageUpdates()`, or the words stay in the old language until something else redraws it. |

## The pitfalls (each one cost a fix in the first pass)

- **Words evaluated at import stay English.** A module-level `const X = t\`...\``, or an object of words, is read once. Words are functions, or `get`ters, called when a screen draws.
- **Screens redraw with `useLanguageUpdates()`.** `<Trans>` and the `useLingui` hook subscribe to the language; `t` from `@lingui/core/macro` does not. A component that reads words through `t` (directly or through a words function) calls `useLanguageUpdates()` at its top (`@/i18n/updates`).
- **A value code compares against stays English.** Ids, route names, enum values, keys, storage values and anything in a `===` or a `switch` never move into a message. The person reads a translated twin of it.
- **Hermes has no `Intl.PluralRules`.** `installPluralRules()` (`plural-rules.ts`) stands in for it, for English, Spanish and Korean only: a language added later needs its rule there, or every plural message throws on a phone. Use `plural()` or an ICU `{n, plural, ...}` and write the categories the language has (Korean: `other`; Spanish: `one`, `many`, `other`; English: `one`, `other`).
- **Korean on the web uses `word-break: keep-all`** (set on `<html>` by the provider): a line breaks between words, never inside one. Do not set `word-break` on a Korean screen's own styles, and never hard-wrap a Korean line.
- **The being's name is a variable.** A person may name their Sylo; every sentence that speaks of it by name takes `${name}` (`useAgentName()` (`state/onboarding.ts`; it falls back to `unnamedSylo()`) or the prop the screen has) and never writes "Sylo" for it. Before a name is given, that fallback, `unnamedSylo()` in `i18n/words.ts`, is "your Sylo" / 내 사일로 / tu Sylo. "Sylo" alone is the product.
- **Dates, numbers and relative days** go through `i18n.date` / `i18n.number` (Lingui) or a plural message, never a hand-built English string.
- **Never concatenate sentences.** Word order differs between English, Korean and Spanish: one message per sentence, with `{placeholders}` (the one place pieces are separate is `AgreeLine`, whose link text must be a real link: see its pieces for how).
- **Brand and tone.** The being is never an agent, assistant or bot in any language; informal address (Korean `~요`, Spanish `tú`). The copy lint enforces the banned words.

## Languages

| Locale | Name        | Notes                                                                                                         |
| ------ | ----------- | ------------------------------------------------------------------------------------------------------------- |
| `en`   | English     | the source                                                                                                    |
| `ko`   | 한국어      | polite informal (해요체); the product and the being are 사일로                                                 |
| `es`   | Español     | neutral Latin American Spanish, informal `tú` (never `vos` or `vosotros`); Sylo stays Sylo                    |

The system language (`es-MX`, `es-419`, `es-ES`, ... any `es*`) shows Spanish. Settings › Appearance › Language lists System / English / 한국어 / Español.
A new language: add it to `LOCALES` and `LANGUAGE_NAMES` (`locales.ts`), a `catalog-<language>.ts` and its line in `catalogs.ts` and `catalogs.web.ts`, `lingui.config.ts` `locales`, the plural rules, the lint's banned words (`tools/src/lint-copy.ts`) and a column of the glossary.

## Copy rules

`pnpm lint:copy` (tools/src/lint-copy.ts) reads the Korean and Spanish catalogs' translations. Banned: Korean 에이전트, 어시스턴트, 비서, 챗봇, 봇, 머신, 기계; Spanish
agente(s), asistente(s), bot(s), chatbot(s), máquina(s). A real exception, such as "user agent" as a technical term, goes on `tools/lint-copy.allowlist.json`
with its translation (`사용자 에이전트`, `agente de usuario`). No em dash in any language: use a plain `-`.
