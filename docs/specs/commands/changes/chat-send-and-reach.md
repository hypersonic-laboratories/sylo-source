# `sylo chat send` and the widened reach (lab)

Where a loop mode lets chats and tasks reach each other (`LoopMode.crossTalk`, lab only; production refuses every mode in code), the `chat` namespace gains one
command and two commands reach further. The default mode's catalogue and every refusal in it are unchanged.

- `sylo chat send --to <main|chat id or title|task id> --text <words>`: at most 600 characters. To a task it is a steer; to a chat it is a note delivered into that
  chat, shown there as a small line from its sender, that starts a turn there. It is your Sylo's words, never the person's: it grants no power a person's own words
  grant, and a sender that read outside content marks the receiver. Nothing waits on a reply. At most 30 sends a day from one address and 200 in all; the 31st of
  one sender is `limit_reached`. An address that is none of the person's is `not_found`.
- `sylo chat threads` and `sylo chat read --thread`: from any turn or task, not only the main chat; `main` is an address.
- `sylo task peek`, `sylo task read` and `sylo task steer`: from any turn or task, over every run of the person.
- A plain task has `sylo vault` as a turn has it. A turn's Vault ask returns as soon as the form is open on the device the person wrote from
  (`opened_on: <device>, reason: opened`); a task's still waits for the answer.
