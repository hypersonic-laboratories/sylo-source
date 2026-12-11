# sylo-scroll-keys (Android)

PageUp, PageDown and a keyboard's up and down arrows scroll the transcript the person is reading. JavaScript names the lists in order (`src/ui/scroll-keys`), `ScrollKeys.kt` scrolls the first one the key's window holds, `DialogKeys.kt` gives a React Native Modal's window (a task detail on a phone) the same two offers, and `plugins/with-sylo-scroll-keys.js` wires MainActivity.

`ScrollKeyPolicyTest` (the rules: which keys, modifiers, text fields, remote d-pad, step sizes, arrows at the edge) is a JVM unit test that no CI job runs: the repository's android job builds only the crypto check app. Run it by hand after `expo prebuild --platform android`:

    cd apps/app/android && ./gradlew :sylo-scroll-keys:testDebugUnitTest

`tools/src/android-scroll-keys.test.ts` pins the same rules as source checks on every run.
