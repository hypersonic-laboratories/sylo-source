# Keep rules for the R8 shrink of the release build (with-sylo-android-r8.js). Library consumer rules cover most of React Native and Expo; these are
# the classes that native code or reflection reaches by name, which R8 cannot see from the Java side.

# The crypto core's JSI module: its C++ adapter finds the module class and its methods through JNI.
-keep class im.sylo.crypto.mobile.** { *; }

# The app's own Expo modules (modules/sylo-*): Expo finds each through its generated module list and reflects on its definition.
-keep class expo.modules.sylo.** { *; }

# react-native-webrtc: its native library registers and calls back into org.webrtc and the module through JNI.
-keep class org.webrtc.** { *; }
-keep class com.oney.WebRTCModule.** { *; }

# Skia and Reanimated/worklets reach their Java classes from C++ (fbjni, JNI lookups by name).
-keep class com.shopify.reactnative.skia.** { *; }
-keep class com.swmansion.reanimated.** { *; }
-keep class com.swmansion.worklets.** { *; }

# MMKV and Nitro modules look up their Java classes from native code.
-keep class com.tencent.mmkv.** { *; }
-keep class com.margelo.nitro.** { *; }

# Names stay readable in Sentry traces: shrink and minify on, renaming off. Attributes that reflection, generics and traces read.
-dontobfuscate
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable
