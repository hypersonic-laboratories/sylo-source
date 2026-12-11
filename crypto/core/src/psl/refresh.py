#!/usr/bin/env python3
"""Moves the core's copy of the Public Suffix List to one commit of the list's repository, by hand: never in CI or a test.

    python3 -I crypto/core/src/psl/refresh.py <commit>

It writes, beside itself:
- public_suffix_list.dat: the list's text at that commit, byte for byte, as the list's repository holds it;
- rules.txt: what the core compiles in, the list's rules (ICANN and private sections together) one per line, each Unicode label as its
  IDNA A-label, sorted by their UTF-8 bytes, under a header naming where they came from;
- source.txt: the commit, the URL it was read from and the text's SHA-256, which the core's tests check the copy against.

A refresh is a change of its own: run the core's tests and the vectors, then commit the three files together. The shared hosts beside them
(shared_hosts.txt, rule 181) name the commit they were checked against: check each against the new list (none may be a rule, `*.` rule or `!`
rule of it; drop one the list now holds) and move its `checked-against` line in the same commit, or the core's tests fail.
"""

import hashlib
import pathlib
import re
import sys
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
URL = "https://raw.githubusercontent.com/publicsuffix/list/{commit}/public_suffix_list.dat"
COMMIT = re.compile(r"[0-9a-f]{40}")
HEADER = [
    "// The Public Suffix List's rules (https://publicsuffix.org/list/), ICANN and private sections together, one per line, each Unicode label",
    "// as its IDNA A-label, sorted by their UTF-8 bytes. Made by refresh.py from public_suffix_list.dat beside it, at the commit source.txt",
    "// names. This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed",
    "// with this file, You can obtain one at https://mozilla.org/MPL/2.0/.",
]


def a_label(label: str) -> str:
    return label if label.isascii() else "xn--" + label.encode("punycode").decode("ascii")


def rules(text: str) -> list[str]:
    """Each line read up to its first whitespace, as the list's own format says; comments and blank lines dropped."""
    out = []
    for line in text.splitlines():
        words = line.split()
        if not words or words[0].startswith("//"):
            continue
        rule = words[0]
        bang = "!" if rule.startswith("!") else ""
        out.append(bang + ".".join(a_label(label) for label in rule.removeprefix("!").split(".")))
    return sorted(set(out), key=lambda rule: rule.encode("utf-8"))


def main() -> None:
    if len(sys.argv) != 2 or COMMIT.fullmatch(sys.argv[1]) is None:
        sys.exit("usage: refresh.py <the list's commit, 40 hexadecimal digits>")
    commit = sys.argv[1]
    url = URL.format(commit=commit)
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read()
    text = data.decode("utf-8")
    (HERE / "public_suffix_list.dat").write_bytes(data)
    (HERE / "rules.txt").write_bytes(("\n".join([*HEADER, *rules(text)]) + "\n").encode("utf-8"))
    digest = hashlib.sha256(data).hexdigest()
    (HERE / "source.txt").write_bytes(f"commit {commit}\nurl {url}\nsha256 {digest}\n".encode("ascii"))
    print(f"public_suffix_list.dat at {commit}: {len(data)} bytes, sha256 {digest}")


if __name__ == "__main__":
    main()
