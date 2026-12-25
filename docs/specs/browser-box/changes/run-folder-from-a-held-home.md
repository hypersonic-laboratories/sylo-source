# The folder a run works in is opened from `~/Sylo` itself, held open

- **PR:** #6424
- **Rules:** 161 amended in place
- **Browser-box spec:** no wire change, no new minor

The box opened a run's folder by its path. It refused a link at the folder's own name, but a program on the computer that put a link in the place of `~/Sylo` at that
moment had the box open, or make, a folder of the same name where the link said, and bubblewrap then bound that one as the run's workspace. The hidden folders were
checked, and made when missing, the same way.

The box now opens `~/Sylo` first, refusing a link, and makes and opens the folders through the descriptor it holds, as the file calls do since
`folders-held-open`. Nothing else of a jail changes. Its mounts are still made at paths under `~/Sylo`, so a program that swaps
`~/Sylo` after the folders are opened and before bubblewrap mounts can still move them, as before.
