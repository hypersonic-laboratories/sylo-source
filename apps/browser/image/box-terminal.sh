#!/bin/sh
# The terminal the window manager's menu opens (box-menu.xml), for the person in a view they hold: they sign in to Claude Code (`claude`) and
# Codex (`codex login --device-auth`) here, by the vendors' own flows, none of which passes through the broker or your Sylo.
set -eu
# A sign-in prints its address for the person to open on their own device, never in the box's Chrome, which your Sylo drives.
export BROWSER=true
cd "$HOME/Sylo" 2>/dev/null || cd "$HOME"
# A selection goes to the clipboard, not only X's primary selection: the clipboard is what neko passes to the person's device.
exec /usr/bin/xterm -maximized -ls -fa Monospace -fs 15 -xrm 'XTerm*selectToClipboard: true'
