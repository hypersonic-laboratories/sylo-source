// Metro turns an imported asset into a module id, which Image, expo-video and expo-font take.
declare module "*.mp4" {
  const asset: number;
  // biome-ignore lint/style/noDefaultExport: an asset module's id is its default export, as Metro's import of it gives.
  export default asset;
}
declare module "*.webp" {
  const asset: number;
  // biome-ignore lint/style/noDefaultExport: as above.
  export default asset;
}
declare module "*.png" {
  const asset: number;
  // biome-ignore lint/style/noDefaultExport: as above.
  export default asset;
}
declare module "*.ttf" {
  const asset: number;
  // biome-ignore lint/style/noDefaultExport: as above.
  export default asset;
}
declare module "*.woff2" {
  const asset: number;
  // biome-ignore lint/style/noDefaultExport: as above.
  export default asset;
}
