#!/bin/sh
# Runs a heavy local job in one of the machine's build slots: `tools/heavy.sh run <label> -- <command...>`, `tools/heavy.sh status`. See tools/src/heavy-slots.ts.
exec node "$(dirname -- "$0")/src/heavy-slots.ts" "$@"
