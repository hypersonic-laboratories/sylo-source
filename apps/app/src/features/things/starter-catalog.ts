/**
 * The starters, as the app reads them: the very catalog your Sylo seeds its to-do list from, so a list and the app can never disagree about an
 * id, a parent or what completes one (the client protocol's to-dos section). The words are the app's (./starter-words.ts); a record holds only an id.
 */
export {
  childrenOfStarter,
  STARTERS,
  type Starter,
  type StarterFact,
  type StarterSource,
  starterFor,
} from "@sylo/protocol/client/starters";
