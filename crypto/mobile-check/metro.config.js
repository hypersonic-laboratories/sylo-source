// biome-ignore-all lint/style/noCommonJs: Metro loads its config with require.
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// Workspace packages are bundled from source, as the app bundles them.
config.resolver.unstable_conditionNames = [...(config.resolver.unstable_conditionNames ?? []), "@sylo/source"];
module.exports = config;
