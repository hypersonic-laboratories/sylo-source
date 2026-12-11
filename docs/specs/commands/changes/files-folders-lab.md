# In lab, `sylo files` knows the person's own folders

- **PR:** the pull request that adds this file
- **Rules:** amends rules 133 to 139 (`sylo files`) in place; no new rule number; lab only (the catalogue of an account whose loop mode keeps a work ledger, on staging and locally), the default mode and production unchanged
- **Deep-gated:** no

The person's Drive has folders of its own to any depth (client protocol change `drive_folders`). The model keeps speaking paths (`Taxes/2025/Receipts`), which the host resolves through the tree
without regard to case; ids never reach it. `--path` is now up to 4096 code points in `list`, `save` and `move`. Added to the lab catalogue only, so the prefix of everyone else stays as it was:

- `sylo files folders [--path P] [--depth N]`: the tree under P (the top without it), one folder a line, its path quoted and how many items it holds directly, depth 2 by default, at most 200 lines
  with an "and N more folders" line.
- `sylo files folder --make <path>`: makes every missing level of the path; an existing one is left as it is.
- `sylo files move` takes `--file` up to 50 times and `--folder <path>` to move or rename a folder (`--path` for its new parent, `--name` to rename). `--name` renames one item.

Renaming and moving a person's folder is allowed (metadata only); deleting one stays on the device in this version. Filing is a write the person asked for: it runs at once, with no card, in limited
work too, since it reaches nobody. A folder command is refused outside the person's own turn. Costs the prefix 40 tokens or fewer, measured by `pnpm prompt:measure`.
