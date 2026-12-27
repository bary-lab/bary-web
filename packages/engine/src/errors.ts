export type BaryErrorCode =
  | 'WEBGPU_UNSUPPORTED'
  | 'NO_ADAPTER'
  | 'DEVICE_LOST'
  | 'CANVAS_CONTEXT'
  | 'WASM_LOAD_FAILED'
  | 'GLB_PARSE_FAILED'
  | 'HDR_PARSE_FAILED'
  | 'INVALID_STATE';

export class BaryError extends Error {
  readonly code: BaryErrorCode;

  constructor(code: BaryErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BaryError';
    this.code = code;
  }
}

export class BaryWebGPUError extends BaryError {
  constructor(
    code: Extract<BaryErrorCode, 'WEBGPU_UNSUPPORTED' | 'NO_ADAPTER' | 'DEVICE_LOST' | 'CANVAS_CONTEXT'>,
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
    this.name = 'BaryWebGPUError';
  }
}

export class BaryAssetError extends BaryError {
  constructor(
    code: Extract<BaryErrorCode, 'WASM_LOAD_FAILED' | 'GLB_PARSE_FAILED' | 'HDR_PARSE_FAILED'>,
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
    this.name = 'BaryAssetError';
  }
}
