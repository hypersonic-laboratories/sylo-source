import type { LinkingOptions } from "@react-navigation/native";

/** The screens, and what each takes. */
export type RootStack = {
  "sign-in": undefined;
  phone: undefined;
  welcome: undefined;
  chat: undefined;
  /** Your Sylo's name and character, to change them. */
  profile: undefined;
};

/** The web build's addresses for each screen. */
export const LINKING: LinkingOptions<RootStack> = {
  prefixes: [],
  config: { screens: { "sign-in": "sign-in", phone: "phone", welcome: "welcome", chat: "", profile: "profile" } },
};
