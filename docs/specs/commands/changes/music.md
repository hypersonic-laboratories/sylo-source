# `sylo music`: the person's music and songs your Sylo makes

- **PR:** #5041
- **Rules:** 263 to 267 new; no client protocol minor (the capabilities `music` and `sparks_music` are named in the client protocol's change files `music` and `sparks_music`); no commands minor
- **Deep-gated:** yes (a new paid path and its secret)

A mode that carries the lab capability `music` (lab and lab-typed; no other mode, and a production deployment refuses lab modes in code), on a host whose music service is configured, has the
namespace `music`. It is offered whether or not the person added the Music app. Of it only its line in `sylo help` is in the prompt: `music: Make songs and add to their music.`

`sylo music make` makes a song from a prompt or from the person's own lyrics, `add` puts audio files of their Files in their Music, `list` reads it, and `playlist` keeps playlists. The songs
are made by one provider behind one maker; the key is a Worker secret that no frame, log or result carries. Each song is kept as a file in `Music/Made by your Sylo`.

**The sentence about the copy.** The service that makes a song keeps a copy, and the commands' help page, the Hub entry and the rule say so in the same words (rule 264).

**Limits.** At most 2 requests a turn or task (lifted in lab for a turn or a task, where the day's 16 takes and the account's ceiling hold), 16 takes a UTC day for the account, each take costs
Sparks (about a third of a free week at the default length; two takes, about three quarters), a request makes no song for a routine's run, and the week's Sparks and the account's day hold
before anything is sent.
