# The AppArmor profile a box runs under on a Docker host that has AppArmor (Ubuntu): Docker's own docker-default with `deny mount` taken out and
# `mount`, `pivot_root` and `userns` allowed. Bubblewrap, which jails every run of your Sylo's code, makes its mount namespace inside a user namespace of
# its own, where these reach no mount of the box; docker-default refuses the mounts outright, so no jail could be built and every run was refused.
# Install it on the host once (`sudo apparmor_parser -r apps/browser/apparmor.profile`, and copy it to /etc/apparmor.d/sylo-box to survive a reboot).
#include <tunables/global>

profile sylo-box flags=(attach_disconnected,mediate_deleted) {
  #include <abstractions/base>

  network,
  # Docker's own socket-family denies, as moby's apparmor template has them: no jail needs any of these.
  deny network ax25,
  deny network ipx,
  deny network appletalk,
  deny network netrom,
  deny network rose,
  deny network econet,
  deny network atmsvc,
  deny network irda,
  deny network wanpipe,
  deny network isdn,
  deny network caif,
  deny network alg,
  deny network vsock,
  capability,
  file,
  umount,
  mount,
  pivot_root,
  userns,

  signal (receive) peer=unconfined,
  signal (send,receive) peer=sylo-box,
  ptrace (trace,read,tracedby,readby) peer=sylo-box,

  deny @{PROC}/* w,
  deny @{PROC}/{[^1-9],[^1-9][^0-9],[^1-9s][^0-9y][^0-9s],[^1-9][^0-9][^0-9][^0-9]*}/** w,
  deny @{PROC}/sys/[^k]** w,
  deny @{PROC}/sys/kernel/{?,??,[^s][^h][^m]**} w,
  deny @{PROC}/sysrq-trigger rwklx,
  deny @{PROC}/kcore rwklx,
  deny /sys/[^f]*/** wklx,
  deny /sys/f[^s]*/** wklx,
  deny /sys/fs/[^c]*/** wklx,
  deny /sys/fs/c[^g]*/** wklx,
  deny /sys/fs/cg[^r]*/** wklx,
  deny /sys/firmware/** rwklx,
  deny /sys/devices/virtual/powercap/** rwklx,
  deny /sys/kernel/security/** rwklx,
}
