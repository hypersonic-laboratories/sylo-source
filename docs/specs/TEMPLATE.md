# Title: what the spec fixes

- **Version:** 1.0
- **Status:** draft
- **Vectors:** [v1.vectors.json](v1.vectors.json)
- **Replaces:** none
- **Replaced by:** none

<!-- Copy to docs/specs/<subject>/v1.md; the rules are in ../README.md. Delete these comments. -->

## Purpose

What this fixes, and between which parts: who produces it, who consumes it, where it is stored.

## Scope

What it covers, and what it leaves to other specs.

## Terms

Words used here with a precise meaning.

## Contract

The formats, fields, encodings and state changes. Number the rules (1, 2, 3) so reviews and case descriptions can cite them. Every input an
implementation refuses is refused by a rule, with an error code.

## Operations

The operations the vectors exercise, named as in the vector file:

| Operation | Inputs | Outputs | Errors |
|---|---|---|---|
| `operation_name` | `name` (bytes) | `name` (text) | `error_code` |

## Errors

| Code | When |
|---|---|
| `error_code` | Rule 1 is broken |

Which code is reported when several apply.

## Extension points

What an implementation does with what it doesn't know: unknown members, values, message types, versions. Only a change these rules already allow can
be a minor version.

## Security considerations

Who controls each input; what is refused rather than repaired; what must run in constant time; what this does not protect against.

## Vectors

How a runner applies each operation's cases, and what the cases cover.

## Changes

| Version | Change |
|---|---|
| 1.0 | First version |
