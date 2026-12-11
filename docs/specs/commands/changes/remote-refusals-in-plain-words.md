# In a loop mode, the refusals of a remote start and send say the true reason in the person's words

- **PR:** this one
- **Rules:** no new flag, no wire change, no client protocol minor or capability; lab loop modes only

**Rule.** The refusal the model relays for a start in a mode the computer does not offer names no flag, mode id or command: it says the session would run asking before each step and that the person can start it at the computer. A send refused because the session runs with full access says that in a line (nothing stops to ask first, so words are not sent into it). The default mode keeps its older words for the same refusals.

The strings live in `packages/cli/src/namespaces/remote.ts` (`PROACTIVE_START_MODE`, `PROACTIVE_WHY`); a test fails when a loop-mode refusal names a flag, a mode id or the words the voice table forbids.
