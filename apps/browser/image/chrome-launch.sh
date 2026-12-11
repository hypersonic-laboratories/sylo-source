#!/bin/sh
# Chrome as a person runs it: a full window on neko's X display, not headless, with no automation switches.
# DevTools go over the pipe the broker started Chrome with (descriptors 3 and 4), never a port: nothing else in the box can reach them.
set -eu

flags="--window-position=0,0 --start-maximized --no-first-run --no-default-browser-check"
flags="$flags --user-data-dir=/home/neko/profile --remote-debugging-pipe"
flags="$flags --password-store=basic --disable-dev-shm-usage"
# Scale 1.5 on neko's 768-pixel-wide screen lays pages out 512 CSS pixels wide, near Chrome's narrowest window. Smooth scrolling
# off: a touch scroll then reaches the video as fewer, larger frames.
flags="$flags --force-device-scale-factor=1.5 --disable-smooth-scrolling"
# A box that was stopped hard leaves a profile marked as crashed, and Chrome then offers "Restore pages?" over every live picture.
# Nobody is there to answer it and nothing is wanted back (the box starts on its own page), so Chrome is told not to ask.
flags="$flags --hide-crash-restore-bubble"

# Up to four tasks share the one display, each in a window of its own, so most of the windows a task works in are behind another. Chrome slows the
# pages of a window it thinks nobody sees: their timers to once a minute, their renderers to a low priority, an occluded window's to a hidden one's. A
# check for people that runs its proof in the background, a page that polls, and a settle that waits on a timer then took minutes. These switches
# have Chrome run every window's pages as it runs the one in front.
flags="$flags --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows"

# A page asks what drives its browser before it asks anything else, and a check for people turns away the ones that answer "automation". Chrome
# marks itself as driven (`navigator.webdriver`) whenever it is started with a DevTools pipe or port: this switch takes that one mark away and
# no other, so the DevTools pipe stays as it is.
flags="$flags --disable-blink-features=AutomationControlled"
# WebGL stays off with no GPU: Chrome's software renderer is kept off by default because untrusted shaders would run in it. Turning it on was
# measured (apps/browser/README.md): a page then names the renderer as a virtual machine's, CreepJS's "like headless" went from 44% to 50%, and a
# page that draws kept three to four cores busy where the box has two. So it is not turned on.

# Chrome fetches models of its own in the background (the optimization guide's, 2 to 28 MB each, about twenty seconds after it starts). They are
# downloads like a page's, and since DevTools sends every download to the box's folder they land there, where DevTools never names them to the
# broker, which can only find and delete them; on a slow host they were still coming when a download test checked the folder. So Chrome is told
# not to fetch them. That costs the box what those models gave Chrome, measured on a box with and without this switch: Safe Browsing's
# client-side phishing model (the visual classifier), Translate's language-detection model, and the page-visibility and omnibox tail-suggestion
# models. Safe Browsing's lists stay on (its threat-list updates and the URL checks against them), and so do the component updates (CRLSet,
# subresource filter) and the spell-check dictionary: they are not downloads of the download manager and never reach the folder. (One list: a
# second --disable-features switch would replace this one, so CHROME_EXTRA_FLAGS may not carry one.)
flags="$flags --disable-features=OptimizationHints,OptimizationTargetPrediction"

# Chrome's own sandbox needs user namespaces: a Cloudflare container (a microVM) has them, Docker's default seccomp profile refuses them.
if [ "${CHROME_SANDBOX:-1}" = "0" ]; then
  flags="$flags --no-sandbox"
fi

# More switches may tune Chrome, never open DevTools to anything but the broker's pipe.
case "${CHROME_EXTRA_FLAGS:-}" in
  *--remote-debugging* | *--remote-allow-origins*)
    echo "chrome-launch: CHROME_EXTRA_FLAGS may not open DevTools" >&2
    exit 64
    ;;
  *--disable-features*)
    echo "chrome-launch: CHROME_EXTRA_FLAGS may not carry --disable-features, which would replace the box's list" >&2
    exit 64
    ;;
esac

# Chrome opens its first window only once the window manager is managing the display. supervisord starts the manager before the X server
# (same priority, by name), so the manager sometimes finds no display, exits, and is started again a second later, after Chrome has mapped
# its window: the manager then takes that window over late and the box has no active window (every window test failed on it). The manager
# sets the current desktop as it starts, which xdotool reads; a manager that never comes up holds Chrome for 15 seconds, no more.
waited=0
while [ "$waited" -lt 150 ] && ! xdotool get_desktop >/dev/null 2>&1; do
  sleep 0.1
  waited=$((waited + 1))
done

# shellcheck disable=SC2086
exec /usr/bin/google-chrome $flags ${CHROME_EXTRA_FLAGS:-} "${CHROME_START_URL:-about:blank}"
