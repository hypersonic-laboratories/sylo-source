# The native messaging host on a PC

- **PR:** #6009
- **Rules:** none added; 825 amended in place; no capability, no new minor
- **Deep-gated:** no. It starts a program as the person, which the PR lists for the security pass

Rule 825 described the desktop app's native messaging host as a Mac's alone. A PC's app has registered and answered as that host too; this writes down what it does there, and gives a PC the wake.

**Where Chrome finds the host.** On a PC Chrome reads no folder for hosts: it reads a value under the person's own registry hive that names the manifest. The app writes that value when it writes the manifest and removes it when the manifest is gone, and writes nothing for the machine.

**`computer`.** The answer is the name the system gives the computer: a Mac's in System Settings, a PC's computer name, Linux's hostname, under the same label rule. The rule said every system but macOS answers `unavailable`, which was not what a PC or Linux did.

**`join`.** On a PC the host folder is under the person's local application data and carries its own access list, handed down, that only that person's account passes: what the modes 0700 and 0600 are on a Mac.

**`wake`.** A PC's host starts its own program file (never one the message names) with the one argument a launch at login carries, as the person, never elevated, with the person's own environment and none of the host's handles, at most once in 30 seconds. The app comes up with its window closed. A launch at login that finds the app running ends and shows nothing. A PC whose app never ran has no host folder, the host makes none, and the answer is `unavailable`. Linux still answers `unavailable`.

**Vectors.** None: the host's conversation carries no frame of this protocol.
