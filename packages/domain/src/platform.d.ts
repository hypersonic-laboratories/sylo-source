// The one global this package uses that Workers, Node and the apps all provide, declared only as far as it uses it, so no runtime's other APIs leak in.

interface TextDecoder {
  decode(input?: Uint8Array): string;
}

declare var TextDecoder: {
  prototype: TextDecoder;
  new (label?: string, options?: { fatal?: boolean }): TextDecoder;
};
