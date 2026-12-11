// biome-ignore-all lint/style/noCommonJs: Babel loads its config with require.
// Expo's own preset, which Metro takes when there is no config; pnpm keeps it out of this package's reach, so it is found from expo, its owner.
const expoPreset = require.resolve("babel-preset-expo", { paths: [require.resolve("expo/package.json")] });

// luma.gl's WebGL adapter reaches its device with import(), which Metro makes a chunk of its own. That chunk shares luma's core with the Mepedia graph's,
// and Expo puts every module two chunks share in the one every web page loads (~250 KB of luma there). A plain require keeps the device in the graph's chunk.
const LUMA_ADAPTER = /[\\/]@luma\.gl[\\/]webgl[\\/]dist[\\/]adapter[\\/]webgl-adapter\.js$/;
function lumaDeviceInGraph({ types: t }) {
  const required = (path) => {
    const [specifier] = path.node.arguments;
    // import("x") becomes Promise.resolve().then(() => require("x")): the same promise of the module, with the module bundled beside its caller
    const resolved = t.callExpression(t.memberExpression(t.identifier("Promise"), t.identifier("resolve")), []);
    path.replaceWith(
      t.callExpression(t.memberExpression(resolved, t.identifier("then")), [
        t.arrowFunctionExpression([], t.callExpression(t.identifier("require"), [specifier])),
      ]),
    );
  };
  return {
    visitor: {
      // biome-ignore lint/style/useNamingConvention: Babel's visitor names the node type.
      CallExpression(path, state) {
        if (path.node.callee.type === "Import" && LUMA_ADAPTER.test(state.filename ?? "")) {
          required(path);
        }
      },
    },
  };
}

module.exports = (api) => {
  api.cache(true);
  // The translation macros (t, msg, Trans) become plain message calls here, so the English text stays inline and the CLI can extract it.
  // the luma plugin acts on that one file and no other (a file `test` in the config would break Expo's cache key, which loads it with no file)
  return { presets: [expoPreset], plugins: ["@lingui/babel-plugin-lingui-macro", lumaDeviceInGraph] };
};
