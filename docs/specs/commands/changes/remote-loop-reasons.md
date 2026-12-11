# A refusal in a loop mode says why, and remote copy stops speaking about Sylo in the third person

- **PR:** #2862
- **Rules:** 175 (amended in place; no new rule number, flag, error code, wire change, capability or client protocol minor; the default mode's policy is unchanged; deep-gated)

**Why.** With nothing but "Nothing was sent." and a hint to leave it, the model invented a reason ("I can't send ... no way to reach it from here"). In a loop mode (`RemoteSessions.proactive`, lab only) each proactive refusal now carries one short true reason in the person's terms: words from what the work read never go to their coding sessions; there was nothing the person typed to send; it is not clear which folder or session they mean and the work will not guess; more than one session fits. The hint says to tell them that in a line and offer to send what they type themselves, or says where to send it as before. The line that says their own message went in place of the work's words adds why, in a loop mode only.

**Copy, both modes.** The strings the model relays no longer say "Sylo on that computer" (now "the app on that computer" or "on that computer"), "to Sylo", "takes none from here" or "can't be reached from here" (now "aren't something I can reach right now"). Codes, `detail` values and the protocol do not change.

**Unchanged.** The default mode, which production runs, keeps "never why": its messages and hints are the earlier strings word for word, pinned by a test. The edge still sends only a text that is exactly the person's own words.
