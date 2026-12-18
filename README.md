<div align="center">

<img src="assets/brand/sylo-logo.svg" alt="Sylo" width="88" height="99" />

# Sylo

**Someone you text, who takes care of life admin for you and keeps what you share private.**

[Website](https://sylo.im) · [How it works](docs/architecture/README.md) · [Run your own server](#run-your-own-server) ·
[Specs](docs/specs/README.md) · [Contributing](CONTRIBUTING.md)

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![CI](https://github.com/hypersonic-laboratories/sylo-source/actions/workflows/ci.yml/badge.svg)](https://github.com/hypersonic-laboratories/sylo-source/actions/workflows/ci.yml)

</div>

---

## What Sylo is

Sylo is one companion, "your Sylo", that you talk to like a person. Tell it what's on your plate and it keeps track. Ask it to remind you,
look something up, write something or handle a longer job, and it gets on with it and tells you when it's done.

This repository is the whole product: the apps, the server, the crypto and the specs they follow. It's published so anyone can read
exactly how Sylo handles their data, check it, and run it themselves.

## Run your own server

Sylo's server comes as one Docker image: your Sylo, the backend that stores its sealed data, a database, and a front door that gets and renews its
own certificate. Nothing of ours is needed to run it, and it sends us nothing.

```sh
read -rs OPENROUTER_API_KEY && export OPENROUTER_API_KEY
docker run -d --name sylo --restart unless-stopped -p 80:80 -p 443:443 -v sylo-data:/data \
  -e SYLO_ADDRESS=203.0.113.7 -e OPENROUTER_API_KEY -e SYLO_ALLOWED_EMAILS=you@example.com \
  ghcr.io/hypersonic-laboratories/sylo-server
```

It needs a machine with a public address and ports 80 and 443 open (amd64 for now), and a model key of your own from
[OpenRouter](https://openrouter.ai). When it starts it prints its address and its fingerprint (`docker logs sylo` shows them). In the app on your
phone, tap the heading of the sign-in screen ten times quickly: nothing on the screen hints at it, and it opens **Use your own server**. Enter the
address, and check that the four groups of the code the app shows match the server's fingerprint before you go on.

**The app can't connect to it yet from the stores.** The App Store and Google Play builds don't offer **Use your own server** for now; our staging
builds do, and a server for them is started with `-e STANDALONE_ENVIRONMENT=staging`, which is for testing only as it also accepts development
devices.

[`apps/selfhost`](apps/selfhost/README.md) lists every setting, what is inside the image, how to build it from this repository and how to update it,
and what to know [before you rely on it](apps/selfhost/README.md#before-you-rely-on-it).

## What it can do

- **Chat** by text, voice message or photo, on iPhone, Android, the web, macOS, Windows and Linux.
- **Remember what matters,** in Mepedia: an encyclopedia of your life you can read, correct and download.
- **Get things done:** reminders, routines, web search, documents, and longer tasks that run in the background.
- **Work with your accounts,** such as Gmail and Google Calendar, only if you connect them.
- **Use a browser for you,** which you can watch and take over at any time.
- **Wait for you on payments:** anything that pays needs your approval on your own device.

## Private by design

| | |
|---|---|
| **Your keys stay with you** | Keys live on your devices. Our backend stores your data only as ciphertext and never holds a key that opens it. |
| **Access you can see** | Your Sylo reads your data only under an *intent* one of your devices signed, naming what, for what, and until when. Background work shows in your Unlock Log. |
| **One Sylo per person** | Each person's Sylo runs in its own isolated instance, never shared with anyone else's. |
| **No retention by the model** | Replies are written on model hosts that keep none of what they're sent, checked before each call leaves. Video clips and voice notes are the exceptions, explained in [the architecture](docs/architecture/README.md). |
| **Approvals the model can't fake** | Payments need an approval signed on your device, which the model can't grant. Saved passwords and cards never reach the model. |
| **Run it where you want** | In our cloud, on your own computer, or on a server of your own, from the same code. |

[`docs/architecture/README.md`](docs/architecture/README.md) explains who can see what, component by component.

## What's in this repository

| Path | What it is |
|---|---|
| [`apps/app`](apps/app/README.md) | The app for iOS, Android and the web (Expo, React Native) |
| [`apps/desktop`](apps/desktop/README.md) | The desktop app for macOS, Windows and Linux (Tauri) |
| [`apps/edge`](apps/edge/README.md) | Your Sylo itself, one per person, on Cloudflare |
| [`apps/api`](apps/api/README.md) | The backend that stores sealed data (Node, Postgres) |
| [`apps/home`](apps/home/README.md) | Your Sylo on your own computer |
| [`apps/selfhost`](apps/selfhost/README.md) | A Sylo server of your own, in one Docker image |
| [`apps/keyrelease`](apps/keyrelease/README.md) | Hands keys to background work, only when it's due |
| [`apps/browser`](apps/browser/README.md) | The browser your Sylo uses, which you can watch and take over |
| [`crypto`](crypto/README.md) | The Rust crypto core and its WebAssembly build |
| [`packages`](packages) | The loop, the `sylo` command line, the protocol and shared code |
| [`docs`](docs) | Architecture and the specs the code implements |
| [`tools`](tools) | Repository checks, and a terminal client for chatting with your Sylo |

## Run it yourself

You'll need **Node 26.10** (see [`.nvmrc`](.nvmrc)), **pnpm 11.28.2**, **rustup**, **Python 3.11+** and **bash 4.4+** (macOS ships an older
one, so install a newer bash on your `PATH`).

### Set up

Install, then build the crypto core, which the rest of the code loads:

```sh
pnpm install --frozen-lockfile

cd crypto && rustup toolchain install && cd ..   # Rust 1.99.0 and the wasm32 target, from crypto/rust-toolchain.toml
pnpm gates:rust                                  # the crate checks (the first run takes a few minutes)
pnpm build:wasm                                  # the WebAssembly module the rest of the code loads
```

### Start your Sylo

```sh
pnpm dev   # serves it at http://127.0.0.1:8787; no Cloudflare account needed
```

For replies, put a model key of your own in `apps/edge/.dev.vars` as `OPENROUTER_API_KEY=...`. That file is ignored by git, so it is never
committed.

### Say hello

```sh
pnpm --filter @sylo/chat dev-users --env local --dev-vars dev-me   # make a local user, then restart pnpm dev
pnpm chat                                                          # chat in your terminal
```

**Going further:** run the backend ([`apps/api`](apps/api/README.md)), the app on a phone or the web ([`apps/app`](apps/app/README.md)),
or the terminal client against other setups ([`tools/chat`](tools/chat/README.md)).

**Checks:** `pnpm check` runs the formatter, linters, type checks and tests. Run `pnpm check:rust` as well when you change `crypto/`.

## Learn more

- [How Sylo works](docs/architecture/README.md): every component, and who can see what
- [Your Sylo on your own computer](docs/architecture/home.md)
- [Memory and Mepedia](docs/architecture/mepedia.md)
- [The specs](docs/specs/README.md): the contracts the code follows, with test vectors
- [The crypto core](crypto/README.md)

## Contributing

Contributions are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first: before we take your first change, you agree to our Contributor
License Agreement, once, with a box in the pull request form. Run `pnpm check` before you open a pull request.

## Security

If you find a security problem, please don't open a public issue. Email **hello@sylo.im** with the details and we'll get back to you.

## License

Sylo is licensed under the [GNU Affero General Public License v3.0](LICENSE). `packages/bundle` is MIT-licensed, so what you build on it
isn't bound by the AGPL. See [`NOTICE`](NOTICE).

<div align="center">
<sub>Made by Hypersonic Laboratories</sub>
</div>
