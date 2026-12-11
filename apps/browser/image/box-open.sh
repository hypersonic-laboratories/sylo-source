#!/bin/sh
# What a program on your Sylo's computer opens a page with: a run's BROWSER (the browser-box spec, rule 161). The address goes to the box's own Chrome over Chrome's
# own hand-over between instances, as a tab of its own accord, so its policies hold. A run has no DISPLAY, so a program that looks for one finds no browser.
set -eu
case "${1:-}" in
  http://* | https://*) ;;
  *)
    echo "box-open: give it one http or https address" >&2
    exit 64
    ;;
esac
# No lock: Chrome isn't running, and only the broker starts it, with the DevTools pipe it drives Chrome by. A run's lock is a copy made at its start
# (`<host>-<pid>`): when that Chrome has ended since, a Chrome started here would take the lock for stale and become a browser of its own, so none is started.
lock=$(readlink /home/neko/profile/SingletonLock 2>/dev/null || true)
pid=${lock##*-}
# Digits alone are a pid: any other word would be a path of /proc that is always there.
case "$pid" in
  "" | *[!0-9]*) pid="" ;;
esac
if [ -z "$pid" ] || [ ! -d "/proc/$pid" ]; then
  echo "box-open: the browser isn't running; open this address yourself: $1" >&2
  exit 1
fi
DISPLAY=:99.0 exec /usr/bin/google-chrome --user-data-dir=/home/neko/profile "$1" >/dev/null 2>&1
