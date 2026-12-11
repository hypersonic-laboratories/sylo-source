# A run's masks are whole folders, never a mount over one file

- **PR:** #5861
- **Rules:** 208 (amended in place; no new rule number, op, argument, error code or flag, no box minor bump; no peer negotiates it; deep-gated)

Before, a run's jail masked each sign-in file and each entry of the Chrome profile on its own: an empty file bound over a file, an empty folder over a
folder. A mount lives on its mountpoint's directory entry, and Linux detaches it when that entry is unlinked or renamed over from another mount namespace.
Chrome saves `Local State` by writing a new file and renaming it over the old one, and a restore of the home puts a sign-in file back the same way, so a
run alive at that moment lost the mask and read the new file, directly and through `/proc/<pid>/root`. A run could also move `~/.claude` or `~/.codex`
to another name, where the next run's masks did not look.

From this change every mask is an empty folder of memory over a whole folder, one of four names straight under the home and a folder itself, mounted
after the run's other folders:

- `~/.claude` when it holds `.credentials.json`, and `~/.codex` when it holds `auth.json`. Only the sign-in is hidden: every other entry (past sessions,
  settings, skills) is put back, writable as it was. Not put back: an entry whose name starts with either program's sign-in file's (a copy being
  written beside it), and an entry that is, or is a folder that holds, either program's sign-in file or `~/Sylo`. A link among the entries is made
  again as a link. At most 128 entries of one folder are put back, the first by name.
- `~/.sylo-code-host`, with nothing put back, as before.
- `~/profile`, with only its three `Singleton` links (`SingletonLock`, `SingletonCookie`, `SingletonSocket`) made again, each pointing where it did at
  the run's start.

An entry is never put back by its name. The broker opens the folder without following a link, lists and opens each entry through that descriptor
without following a link, checks what it holds (a file or a folder, of the folder's own device), and bubblewrap binds the descriptor. What is put back
is then the thing that was checked: a link an earlier run left in the folder, or an entry or the folder swapped for a link between the check and the
mount, cannot make a mask show the home or `~/Sylo`. A link is words, and is read in the run's own view, where the masks hold. The run's program is
started with none of those descriptors open: bubblewrap closes each as it is mounted, and the box closes them again before the program.

What is put back holds nothing the jail hides. Each program's sign-in file is found through any link in its folder's or its file's place, so a
sign-in that one program's folder holds for the other (a link at `~/.claude` to `~/.codex`, or to a folder below it) is not put back with that
folder, nor is the entry that holds it. And `~/Sylo` is a folder at its own name as a run starts: a link left there is taken away and a folder made
in its place, as one is when `~/Sylo` was moved away. The hidden folders and a run's one folder are mounted at paths under that name, and through a
link they would be where the link says: in a program's folder, whose mask would then put the folder back over them, or on the home. What the link
named stays where it is.

A link in the place of `~/.claude` or `~/.codex` is not followed to mask a folder: a run chooses a link's target, and a mask that followed one to the
home or to `~/Sylo` and put that folder's entries back would show the other sign-in and the folders kept from the run. The sign-in file reached through
the link is covered by an empty file instead, as before this change, mounted after every folder's mask so that none is over it; that mount is over one
file, so a rename over the file takes it away.

What a run notices: a masked folder cannot be moved or removed by the run; a file the run makes at the top of `~/.claude` or `~/.codex` while that
folder is masked is in memory and goes with the run (what it writes inside an entry put back is kept; a folder with no sign-in yet is not masked, so a
sign-in made from a run is still saved); an entry made at the top of the folder outside the run after it started is not seen by it; an entry put back
cannot be renamed over by the run, and one that something outside the run replaces by a rename reads as it was at the run's start for the rest of the
run; a run is refused when an entry put back is replaced between the broker's opening it and the mount (bubblewrap compares its inode and device); a
link at `~/Sylo` is gone once a run has started; and the profile's links are copies, so when the Chrome they name has ended since the run started,
`box-open` says the browser isn't running and starts none, where a Chrome started from the run would have taken the copied lock for stale and become
a browser of its own.

Not closed by this change: a masked folder that is itself replaced from outside while a run goes (a restore of the home swaps the home's top entries)
is not masked for that run any more; a sign-in made after a run started in a folder that held none is not masked for that run; a sign-in a program
writes through a link an earlier run put in its file's place is where that run pointed it, with no mask, and so is one written into a file a run made
beforehand with a second name elsewhere (a hard link); a link in the place of `~/profile` gets no mask, which a run cannot make while the profile is
masked; and what a run moved out of `~/Sylo` to another name, a hidden folder included, is read there by a later run, as it was before this change.
