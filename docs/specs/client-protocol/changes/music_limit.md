# A refused music frame says which limit refused it

- **PR:** #5135
- **Rules:** capability `music_limit` (`CAPS`), no new minor
- **Deep-gated:** no

`music_result` and a take of `music_job` whose `code` is `limit_reached` carry `limit`, one of `takes_day`, `sparks_week`, `account_day`, `library_full`, `storage_full`, `in_flight`, `playlists_full` and `playlist_songs`: the cap that refused, so a client says the right words and never guesses from what the person was doing. The names are content-free: no count, no amount, no price. A connection that did not say `music_limit` is sent the frames without `limit`.
