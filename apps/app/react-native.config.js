// biome-ignore-all lint/style/noCommonJs: the community CLI loads this config with require.
// What autolinking links where. A Map card draws Apple's own maps on iOS (react-native-maps) and MapLibre on our own tiles on Android (@maplibre/maplibre-react-native): neither
// platform links the other's map. In particular react-native-maps on Android would pull in Google's Play services map SDK, which a Sylo build keeps out (no Google key, no usage reports).
module.exports = {
  dependencies: {
    "react-native-maps": { platforms: { android: null } },
    "@maplibre/maplibre-react-native": { platforms: { ios: null } },
  },
};
