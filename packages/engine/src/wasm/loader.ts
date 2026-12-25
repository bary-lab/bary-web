import { FerrumAssetError } from '../errors.js';
import { EMBEDDED_WASM_BASE64, WASM_GZIP_BYTES, WASM_RAW_BYTES } from './embedded.js';

export interface WasmLoadOptions {
  /** Optional custom URL pointing to `ferrum.wasm`. */
  wasmUrl?: string | URL;
  /** Optional raw `.wasm` binary bytes (skips network fetch and base64 decode). */
  wasmBytes?: BufferSource;
}

export const FERRUM_WASM_META = {
  rawBytes: WASM_RAW_BYTES,
  gzipBytes: WASM_GZIP_BYTES,
} as const;

let cachedModule: WebAssembly.Module | null = null;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Compiles and caches the Ferrum Rust WebAssembly kernel module.
 * Works zero-config across browsers, bundlers (Vite/Webpack/Rollup), Web Workers, and Node.js.
 */
export async function loadFerrumWasm(options?: WasmLoadOptions): Promise<WebAssembly.Module> {
  if (!options?.wasmBytes && !options?.wasmUrl && cachedModule) {
    return cachedModule;
  }

  try {
    if (options?.wasmBytes) {
      return await WebAssembly.compile(options.wasmBytes);
    }

    if (options?.wasmUrl) {
      const response = await fetch(options.wasmUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching ${String(options.wasmUrl)}`);
      }
      if (typeof WebAssembly.compileStreaming === 'function') {
        try {
          return await WebAssembly.compileStreaming(response.clone());
        } catch {
          // Fall back if server lacks application/wasm MIME header
        }
      }
      return await WebAssembly.compile(await response.arrayBuffer());
    }

    const bytes = decodeBase64(EMBEDDED_WASM_BASE64);
    const mod = await WebAssembly.compile(bytes);
    cachedModule = mod;
    return mod;
  } catch (cause) {
    throw new FerrumAssetError(
      'WASM_LOAD_FAILED',
      `Failed to compile Ferrum WebAssembly kernel: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}
