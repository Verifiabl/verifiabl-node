// The parts of the WebAssembly JavaScript API this package uses. @types/node
// does not declare them, and the DOM library would add browser globals the
// package must not use.
declare namespace WebAssembly {
  class Module {
    constructor(bytes: Uint8Array);
  }

  class Instance {
    constructor(module: Module, imports: Record<string, never>);
    readonly exports: Record<string, unknown>;
  }

  class Memory {
    readonly buffer: ArrayBuffer;
  }

  class RuntimeError extends Error {}

  class Exception {}

  function compile(bytes: Uint8Array): Promise<Module>;
}
