/**
 * with-apk-size: ship the native libraries compressed inside the APK (`expo.useLegacyPackaging=true` in gradle.properties), and give Gradle the memory that costs.
 *
 * The default stores the .so files uncompressed, so the system can map them straight out of the APK. Legacy packaging deflates them (about
 * half the size) and the installer extracts them once, at install; the libraries load from that copy exactly as they did, so a launch costs
 * nothing more. A build handed over as a file (the internal APK, the self-updating Sylo Dev build) is that much smaller to download. A Play
 * bundle is delivered compressed either way, so there the change only costs the installed app the extracted copy.
 *
 * The cost is heap: the APK packager deflates every library of every ABI inside the Gradle process. Expo's template gives that process 2 GB, which the
 * app outgrew (about 170 MB of compressed libraries): `:app:packageRelease` then died with a bare "A failure occurred while executing
 * PackageAndroidArtifact$IncrementalSplitterRunnable" (its cause, `OutOfMemoryError: Java heap space`, shows only with --stacktrace), on some builds and not
 * others by how the collector happened to run. Every build now asks for 6 GB, which is only a ceiling the process grows into.
 */
const { withGradleProperties } = require("expo/config-plugins");

const PACKAGING = { key: "expo.useLegacyPackaging", value: "true" };
const JVM_ARGS = { key: "org.gradle.jvmargs", value: "-Xmx6g -XX:MaxMetaspaceSize=1g" };

/** Sets each of the properties in the gradle.properties list `properties`, replacing a value the template wrote and adding one it did not. */
function apply(properties) {
  for (const { key, value } of [PACKAGING, JVM_ARGS]) {
    const at = properties.findIndex((property) => property.type === "property" && property.key === key);
    if (at >= 0) {
      properties[at].value = value;
    } else {
      properties.push({ type: "property", key, value });
    }
  }
  return properties;
}

module.exports = function withApkSize(config) {
  return withGradleProperties(config, (c) => {
    apply(c.modResults);
    return c;
  });
};
module.exports.apply = apply;
module.exports.JVM_ARGS = JVM_ARGS;
