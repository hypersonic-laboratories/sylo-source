# iOS tab symbols (generated)

Custom SF Symbol sets for the iOS tab bar, written by `node scripts/brand/make-nav-symbols.mjs`
from `scripts/brand/nav-glyphs/construct.mjs` (the same geometry as `src/design/glyphs/sylo-nav.ts`).
`sylo.library` and `sylo.remote` are regenerated from `sylo-nav.ts` by `node scripts/brand/make-nav-symbols.mjs`, which scales the
24-unit drawing per weight and scale (not re-stroked); `make-nav-symbols.test.ts` fails when they drift. Never edit these by hand: the generator winds holes for nonzero (symbols ignore evenodd) and
re-runs the construction at SF's stroke for each of the 27 weight × scale variants.

- One set per glyph, the form the bar draws in both states (ruling 34): `sylo.<tab>.fill` (the solid
  form) for Chat, Feed, Ideas, Today, Things, Library and Mepedia, `sylo.search` (the plain lens: not
  in the bar since the founder's IA change, kept so Search can return). The outline forms are
  Android/web only and are not shipped here.
- Each glyph is sized optically against the SF symbol it replaces (`IOS_OPTICAL` in construct.mjs).
- **Tuned for tab-bar weights (Ultralight to Bold; Bold is what Bold Text asks for).** Heavy and Black
  compile, but Today's rays shrink to beads and Library's spine bands thin out there. Don't reuse
  these names for heavy-weight UI elsewhere; draw a dedicated symbol.
- `sylo.<tab>.selected.imageset`: the selected form in the selected ink (`src/nav/selectedInk.ts`),
  vector PDFs drawn original (never tinted): Any, Dark, and both under Increase Contrast. NativeTabs
  shows them as the selected icon once the binary has them (`SELECTED_GRADIENT_IN_BINARY`). Images
  don't take weights, so unlike the symbol they don't thicken under Bold Text.
- `review/`: the pod and plush directions for `?iconset=` (dev builds only). The config plugin copies
  them only when `SYLO_REVIEW_ICONS=1` (set by the dev scripts) or `EAS_BUILD_PROFILE=development`.

`plugins/withSyloSymbols.js` copies them into `ios/Sylo/Images.xcassets` on every prebuild.
