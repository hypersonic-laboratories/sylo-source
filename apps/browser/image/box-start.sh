#!/bin/sh
# The box's entry. Takes the start's id and secret out of the environment before anything else starts, into a file only root reads, so they
# reach the broker alone and never Chrome, neko or their helpers; the code host's id and secret likewise, into a file of their own. Then
# supervisord starts the X server, the window manager, the broker and the code host.
set -eu
# The runtime's container hands the box a root folder owned by an id of its own, not root's, and the code host runs a coding program only
# from folders root or the box's user owns (the device-host spec, rule 42), so root takes it back. Should it fail, only coding is refused.
chown 0:0 / 2>/dev/null || true
umask 077
mkdir -p /run/sylo-box
printf '%s=%s\n%s=%s\n' SYLO_BOX_START "${SYLO_BOX_START:-}" SYLO_BOX_SECRET "${SYLO_BOX_SECRET:-}" >/run/sylo-box/start.env
printf '%s=%s\n%s=%s\n' SYLO_CODE_HOST_ID "${SYLO_CODE_HOST_ID:-}" SYLO_CODE_HOST_SECRET "${SYLO_CODE_HOST_SECRET:-}" >/run/sylo-box/code-host.env
# neko's secrets, if the runtime gave any: root's file likewise, read by the broker as root and handed to neko alone, so X, PulseAudio, the window
# manager, Chrome and everything else supervisord starts never inherit them (a process of the box's user can read the environment of one it may dump).
: >/run/sylo-box/neko.env
for name in NEKO_SESSION_API_TOKEN NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD NEKO_MEMBER_MULTIUSER_USER_PASSWORD NEKO_WEBRTC_ICESERVERS_BACKEND NEKO_WEBRTC_ICESERVERS_FRONTEND; do
  eval "if [ \"\${$name+set}\" = set ]; then printf '%s=%s\\n' $name \"\${$name}\" >>/run/sylo-box/neko.env; fi"
  unset "$name"
done
# The next window number, which the broker keeps here so a broker that supervisord restarts does not reuse a window number.
mkdir -p /run/sylo-box-state
chown neko /run/sylo-box-state
# ~/Sylo, the home folder's place for work, the box's user's own: made at each start, whatever home the start began with (apps/browser/README.md).
install -d -o neko -g neko -m 0755 /home/neko/Sylo
unset SYLO_BOX_START SYLO_BOX_SECRET
unset SYLO_CODE_HOST_ID SYLO_CODE_HOST_SECRET
umask 022
exec /usr/bin/supervisord -c /etc/neko/supervisord.conf
