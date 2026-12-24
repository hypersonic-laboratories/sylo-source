// The first half of the store contract on the sealed store, apart from sealed-store.test.ts: with real keys the two together outlast one file's time on a busy runner.
import { describeChatAndNotesContract } from "./store-contract.ts";
import { TestPerson } from "./test-backend.ts";
import { withSealedStore } from "./test-sealed-store.ts";

describeChatAndNotesContract("SealedStore", withSealedStore(new TestPerson()));
