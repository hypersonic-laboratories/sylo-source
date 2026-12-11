# Security

If you find a security problem in Sylo, please tell us privately. Don't open a public issue or a pull request for it.

## How to report

- Use **Report a vulnerability** under this repository's **Security** tab, which opens a private report only the maintainers see, or
- email **hello@sylo.im**.

Say what you found, how to reproduce it, and which part it touches (an app, the edge Worker, the backend, the key-release Worker, the crypto
core). A proof of concept helps. Please don't test against other people's accounts or data: an account of your own, or a deployment you run
yourself, is enough to show a problem.

We'll confirm we received your report and tell you what we do about it. Please give us time to fix it before you write about it in public.

## What the design already says

Each spec ends with its own security considerations, which state what the design protects and what it does not: see
[`docs/specs/crypto-objects/v1.md`](docs/specs/crypto-objects/v1.md) and [`docs/specs/client-protocol/v1.md`](docs/specs/client-protocol/v1.md).
A limit written there is known. A report is still welcome when one turns out worse than written, or when the code does not do what a spec says.
