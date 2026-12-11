// The turbo module's iOS class. From uniffi-bindgen-react-native's template, kept here: React Native's codegen puts each library's spec
// header under a folder of its name, so the import names the folder.
#ifdef __cplusplus
#import "sylo-crypto-mobile.h"
#endif

#ifdef RCT_NEW_ARCH_ENABLED
#import <SyloCryptoMobileSpec/SyloCryptoMobileSpec.h>

@interface CryptoMobile : NSObject <NativeCryptoMobileSpec>
#else
#import <React/RCTBridgeModule.h>

@interface CryptoMobile : NSObject <RCTBridgeModule>
#endif

@end
