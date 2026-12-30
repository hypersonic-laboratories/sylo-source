/** The first crypto core version that knows the scope `peers`, the card and the line (crypto objects spec, change `peers`). */
export const PEERS_CORE = 3;
/** The first crypto core version that makes and opens talk keys (crypto objects spec, change `talk`): below it there is no epoch, no record and no card. */
export const TALK_CORE = 5;
/** The first crypto core version that checks a group's log and makes its entries and sets (crypto objects spec, change `groups`): below it a phone lists no group. */
export const GROUPS_CORE = 6;
/** The first crypto core version that wraps a talk secret for a browser and says when the account's talk card is owed a turn (crypto objects spec, change `web-talk`). */
export const WEB_TALK_CORE = 7;
