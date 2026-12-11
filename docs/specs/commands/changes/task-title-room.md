# A task's title has room for 16 characters of Chinese, Japanese or Korean

- **PR:** #3191
- **Rules:** 100 (amended in place; no new flag, no wire change, no client protocol minor or capability)

**Rule 100.** The room a task's title has, past its first 6 words, is 48 bytes of UTF-8 for its characters outside ASCII (it was 24), which the prompt's title budget follows (48 estimated tokens): about 16 Chinese, Japanese or Korean characters or 24 Cyrillic ones. A title in a script written without spaces is cut to the graphemes that fit, never inside one, so it is no longer cut after 8 characters in the middle of a word.
