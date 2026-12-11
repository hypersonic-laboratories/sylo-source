# A browser that can't pay, where it is the only one there is, sends the task nowhere it can't go

- **PR:** (this change)
- **Rules:** 107 (amended in place; no new rule number, action, flag, code or wire change, no client protocol minor or capability)

**Rule 107, `sylo browser pay`, a browser that can't.** Both hints for a browser that can't pay (`This browser can't pay on this page.` and
`This browser can't pay at this checkout.`) begin with `sylo browser open --in cloud`, the way on in your Sylo's own browser. While the account's last
head names a computer as its home, the person's Chrome is the only browser there is and `--in cloud` means their Chrome (rule 214), so that hint sent
the task back to the same Chrome that had just refused. There, the message is unchanged and the hint says your Sylo lives on their computer, so there
is no browser of your own to open it in, then gives the rest of the same hint: tell them in one message what pressing it does and where, or (where a
pay path hands over) ask them with `sylo task ask --takeover` to take over and pay. Where your Sylo lives in the cloud, the words are unchanged.
