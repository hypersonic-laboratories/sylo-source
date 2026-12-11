/** Whether this platform makes a thumbnail from a file's bytes read from the Drive (the web: in memory). A phone's decoders want a path, and a path is a plaintext copy, so it makes them only at upload (./media.ts). */
export const MAKES_FROM_BYTES = false;
