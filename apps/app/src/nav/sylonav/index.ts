/**
 * SyloNav (Android + web; iOS uses the system tab bar). Import from here: the barrel is the folder's
 * public API. (Deep `@/` imports of platform-split files resolve their `.android` / `.web` variants
 * correctly too.)
 */
export { hasRail, panel, type ShellGeometry, shellGeometry } from "./layout";
export { type NavTier, setGlassTuning, setNavTierOverride, useNavTier } from "./material";
export { NavGlass } from "./NavGlass";
export { NavTarget } from "./NavTarget";
export { SyloNav } from "./SyloNav";
export { MAIN_ID, NavTargetContext, type NavTargets, useNavTargets } from "./target";
