# A to-do whose words the person changes in the chat is renamed

- **PR:** #6311
- **Rules:** 611 (amended in place; no new rule number, no wire change, no capability, no client protocol minor); the commands spec's rule 192 amended in place

"Change my to-do X to Y" answered `Not done: it could not be done just now.` every time: the change wrote a new title, and the list refuses one, since an item's title says what it is and never changes. The words are now kept as the person's name for the item, as a rename on a device keeps them, and the item's own title given back takes the name off. What the feed and Lately read, what the Journal writes when it is done, and what `sylo todo add` finds there already are the words shown, so the old ones no longer count as being on the list.
