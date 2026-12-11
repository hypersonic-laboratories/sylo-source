#!/usr/bin/env bash
# Fails unless every artifact holds exactly the key page origins its build may carry (crypto objects spec, rule 249's table) and no other
# `https://keys.*.sylo.im`. Standalone: it sources nothing, looks nothing up in the repository and reads no environment, so a stray variable can never
# relax a store build. Usage:
#   key-origins.sh --store <file>...                      staging's and production's origins
#   key-origins.sh --dev <owner key origin> <file>...     the owner's origin and production's (a dev build, whose core is swapped)
# It fails closed: no file, a file that is missing, empty or unreadable, a grep that errors, or any file's origins differing from the wanted set.
set -Eeuo pipefail

fail() {
  printf 'key-origins: %s\n' "$*" >&2
  exit 1
}

[[ $# -ge 1 ]] || fail "usage: --store <file>... | --dev <owner key origin> <file>..."
case $1 in
  --store)
    want="$(printf '%s\n' https://keys.staging.sylo.im https://keys.sylo.im | sort)"
    shift
    ;;
  --dev)
    [[ $# -ge 2 ]] || fail "--dev takes the owner's key origin"
    origin="$2"
    [[ ${origin} =~ ^https://keys\.[a-z0-9-]+\.sylo\.im$ ]] || fail "${origin} is not an owner's key page origin"
    [[ ${origin} != https://keys.staging.sylo.im ]] || fail "${origin} is staging's, not an owner's"
    want="$(printf '%s\n' "${origin}" https://keys.sylo.im | sort)"
    shift 2
    ;;
  *) fail "the first argument is --store or --dev <owner key origin>" ;;
esac
[[ $# -ge 1 ]] || fail "no artifact to read"

read_count=0
for file in "$@"; do
  [[ -f ${file} && -s ${file} && -r ${file} ]] || fail "${file} is missing, empty or unreadable"
  status=0
  found="$(grep -a -o -E 'https://keys\.([a-z0-9-]+\.)?sylo\.im' -- "${file}" | sort -u)" || status=$?
  # grep's 1 is "no match" (the sets then differ below); 2 is an error.
  [[ ${status} -le 1 ]] || fail "reading ${file} failed"
  if [[ ${found} != "${want}" ]]; then
    fail "${file} holds the key page origins [${found//$'\n'/ }], not exactly [${want//$'\n'/ }]"
  fi
  read_count=$((read_count + 1))
done
[[ ${read_count} -ge 1 ]] || fail "no artifact was read"
