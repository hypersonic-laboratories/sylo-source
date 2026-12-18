# Contributing

Thank you for helping. Before we take your first change, you agree to the Sylo Contributor License Agreement ([`CLA.md`](CLA.md)), once.

## Why there is a CLA

Sylo is licensed under AGPL-3.0, and `packages/bundle` under MIT (see NOTICE). The CLA lets Hypersonic Laboratories also license your contribution under
other terms. You keep the copyright in your work.

## How you agree

The pull request form has a box for it: tick it when you open your first pull request. It covers that pull request and the ones after it, until
the agreement's text changes. If a pull request holds commits by someone else, they agree too, with the same sentence in a comment on it.

## How a change lands

This repository's `main` is written from the tree the maintainers work in, so a pull request is never merged here with GitHub's button. A
maintainer reads it and brings the change into that tree, and it arrives here with the next update of `main`. Your pull request is then closed
with a note saying so.

Run `pnpm check` before you open a pull request. For a security problem, don't open one: [`SECURITY.md`](SECURITY.md) says how to report it
privately.
