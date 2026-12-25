export type FerrumErrorCode =
  | 'WEBGPU_UNSUPPORTED'
  | 'NO_ADAPTER'
  | 'DEVICE_LOST'
  | 'CANVAS_CONTEXT'
  | 'WASM_LOAD_FAILED'
  | 'GLB_PARSE_FAILED'
  | 'INVALID_STATE';

export class FerrumError extends Error {
  readonly code: FerrumErrorCode;

  constructor(code: FerrumErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'FerrumError';
    this.code = code;
  }
}

export class FerrumWebGPUError extends FerrumError {
  constructor(
    code: Extract<FerrumErrorCode, 'WEBGPU_UNSUPPORTED' | 'NO_ADAPTER' | 'DEVICE_LOST' | 'CANVAS_CONTEXT'>,
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
    this.name = 'FerrumWebGPUError';
  }
}

export class FerrumAssetError extends FerrumError {
  constructor(
    code: Extract<FerrumErrorCode, 'WASM_LOAD_FAILED' | 'GLB_PARSE_FAILED'>,
    message: string,
    options?: ErrorOptions,
  ) {
    super(code, message, options);
    this.name = 'FerrumAssetError';
  }
}
