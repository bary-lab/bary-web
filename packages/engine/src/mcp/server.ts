import { exportSceneToHTMLWithMetrics } from '../export/htmlExporter.js';
import {
  applySceneIRPatch,
  diffSceneIR,
  type BarySceneIRPatch,
  type IRPatchOp,
} from '../ir/bridge.js';
import {
  BARY_SCENE_IR_SCHEMA,
  BARY_SCENE_IR_VERSION,
  parseSceneIR,
  safeParseSceneIR,
  serializeSceneIR,
  type BarySceneIR,
} from '../ir/schema.js';
import { computeWorldNodeGeometries } from '../verify/math3d.js';
import { autoFixSceneIR, type AutoFixOptions } from '../verify/autofix.js';
import { generateDemoSceneIR, type DemoSceneVariant } from '../verify/demoScene.js';
import { verifySceneIR, type VerifyOptions } from '../verify/verify3d.js';

export const BARY_MCP_PROTOCOL_VERSION = '2024-11-05' as const;
export const BARY_MCP_SERVER_NAME = 'bary-mcp' as const;
export const BARY_MCP_SERVER_VERSION = '2.4.76' as const;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface McpToolCallResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export const BARY_MCP_RESOURCES: McpResourceDefinition[] = [
  {
    uri: 'bary://server/info',
    name: 'Bary MCP Server Info',
    description: 'Runtime version, supported BarySceneIR schema, and registered MCP tool names.',
    mimeType: 'application/json',
  },
  {
    uri: 'bary://schema/ir-v1',
    name: 'BarySceneIR v1 Schema Summary',
    description: 'Canonical bary.scene.v1 collections, physical light units, PBR material fields, and embedded texture contract.',
    mimeType: 'application/json',
  },
];

export const BARY_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'bary_validate_ir',
    description:
      'Strictly validate a bary.scene.v1 JSON object or string against schema rules, references, finite values, camera planes, and hierarchy acyclicity.',
    inputSchema: {
      type: 'object',
      properties: {
        ir: {
          description: 'BarySceneIR JSON object or serialized JSON string.',
        },
      },
      required: ['ir'],
    },
  },
  {
    name: 'bary_verify_scene',
    description:
      'Run deterministic verify-3d geometric & lighting audit (penetration/OBB SAT, floating/grounding, hierarchy cycles, NaN/degenerate transforms, camera frustum & near-plane clip, dark/overexposed lighting).',
    inputSchema: {
      type: 'object',
      properties: {
        ir: { description: 'BarySceneIR JSON object or serialized JSON string.' },
        options: {
          type: 'object',
          description: 'Optional tolerance overrides (penetrationTolerance, floatingTolerance, aspect, etc.).',
        },
      },
      required: ['ir'],
    },
  },
  {
    name: 'bary_autofix_scene',
    description:
      'Deterministically compute and apply minimal patches to resolve penetration (MTV), floating objects, unnormalized quaternions, hierarchy cycles, dark/overexposed scenes, and camera framing, then re-verify.',
    inputSchema: {
      type: 'object',
      properties: {
        ir: { description: 'BarySceneIR JSON object or serialized JSON string.' },
        options: {
          type: 'object',
          description: 'Optional auto-fix and verify tolerance options (maxIterations, penetrationTolerance, etc.).',
        },
      },
      required: ['ir'],
    },
  },
  {
    name: 'bary_diff_ir',
    description:
      'Compute a minimal ID-addressed semantic diff (bary.scene.patch.v1) between two BarySceneIR snapshots.',
    inputSchema: {
      type: 'object',
      properties: {
        before: { description: 'Baseline BarySceneIR object or JSON string.' },
        after: { description: 'Modified BarySceneIR object or JSON string.' },
      },
      required: ['before', 'after'],
    },
  },
  {
    name: 'bary_patch_ir',
    description:
      'Apply declarative node/material/camera/light/environment patch operations cleanly to a BarySceneIR and return the canonical updated IR.',
    inputSchema: {
      type: 'object',
      properties: {
        ir: { description: 'Target BarySceneIR object or JSON string.' },
        patch: {
          description: 'BarySceneIRPatch object ({ ops: [...] }) or raw IRPatchOp array.',
        },
      },
      required: ['ir', 'patch'],
    },
  },
  {
    name: 'bary_export_html',
    description:
      'Compile a BarySceneIR into a zero-CDN, self-contained single-file interactive WebGPU + Canvas3D HTML viewer, returning the HTML and exact raw & gzip byte counts.',
    inputSchema: {
      type: 'object',
      properties: {
        ir: { description: 'BarySceneIR object or JSON string.' },
        title: { type: 'string', description: 'Optional HTML page title override.' },
        includeVerifyReport: { type: 'boolean', description: 'Embed verify-3d status badge (default true).' },
        initialCodeDrawerOpen: { type: 'boolean', description: 'Open IR code drawer on load (default false).' },
      },
      required: ['ir'],
    },
  },
  {
    name: 'bary_generate_demo_scene',
    description:
      'Generate the flagship 30-second Killer Demo industrial robotic pedestal scene in bary.scene.v1 format (clean or broken-with-penetration/floating).',
    inputSchema: {
      type: 'object',
      properties: {
        variant: {
          type: 'string',
          enum: ['clean', 'broken'],
          description: 'Demo scene variant ("clean" passes verify-3d 100/100; "broken" demonstrates AI penetration & floating errors).',
        },
      },
    },
  },
  {
    name: 'bary_inspect_scene',
    description:
      'Return a compact LLM-friendly structural manifest of a BarySceneIR (node/material/texture/light/camera/animation counts, world bounds, active camera, physical light units, and quick health summary).',
    inputSchema: {
      type: 'object',
      properties: {
        ir: { description: 'BarySceneIR JSON object or serialized JSON string.' },
      },
      required: ['ir'],
    },
  },
];

function unwrapRawIR(input: unknown): BarySceneIR {
  if (typeof input === 'string') {
    return JSON.parse(input) as BarySceneIR;
  }
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    return input as BarySceneIR;
  }
  throw new Error('Expected `ir` to be a BarySceneIR object or JSON string.');
}

function okTool(payload: unknown): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function errTool(message: string): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
    structuredContent: { error: message },
    isError: true,
  };
}

export interface BaryMcpServerOptions {
  serverName?: string;
  serverVersion?: string;
}

/**
 * Zero-dependency JSON-RPC 2.0 MCP Server exposing Bary's deterministic 3D IR,
 * `verify-3d`, `autoFixSceneIR`, semantic diff/patch, and single-file HTML export tools.
 */
export class BaryMcpServer {
  readonly serverName: string;
  readonly serverVersion: string;

  constructor(options: BaryMcpServerOptions = {}) {
    this.serverName = options.serverName ?? BARY_MCP_SERVER_NAME;
    this.serverVersion = options.serverVersion ?? BARY_MCP_SERVER_VERSION;
  }

  listTools(): McpToolDefinition[] {
    return BARY_MCP_TOOLS;
  }

  listResources(): McpResourceDefinition[] {
    return BARY_MCP_RESOURCES;
  }

  readResource(uri: string): { uri: string; mimeType: string; text: string } | null {
    if (uri === 'bary://server/info') {
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            name: this.serverName,
            version: this.serverVersion,
            protocolVersion: BARY_MCP_PROTOCOL_VERSION,
            sceneIrSchema: BARY_SCENE_IR_SCHEMA,
            sceneIrVersion: BARY_SCENE_IR_VERSION,
            tools: BARY_MCP_TOOLS.map((t) => t.name),
          },
          null,
          2,
        ),
      };
    }
    if (uri === 'bary://schema/ir-v1') {
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            schema: BARY_SCENE_IR_SCHEMA,
            version: BARY_SCENE_IR_VERSION,
            collections: ['cameras', 'lights', 'materials', 'textures', 'nodes', 'animations'],
            lightKinds: ['directional', 'point', 'spot', 'rectArea', 'diskArea'],
            lightUnits: ['legacy', 'watts', 'candela', 'lux'],
            alphaModes: ['opaque', 'mask', 'blend'],
            toneMappings: ['agx-punchy', 'agx', 'aces', 'neutral'],
            materialTextureSlots: [
              'albedoTextureId',
              'normalTextureId',
              'metallicRoughnessTextureId',
              'emissiveTextureId',
              'anisotropyTextureId',
            ],
          },
          null,
          2,
        ),
      };
    }
    return null;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    try {
      switch (name) {
        case 'bary_validate_ir': {
          const parsed = safeParseSceneIR(args.ir);
          return okTool({
            valid: parsed.ok,
            schema: parsed.value?.schema ?? 'bary.scene.v1',
            errors: parsed.errors,
            warnings: parsed.warnings,
            canonicalJson: parsed.ok && parsed.value ? serializeSceneIR(parsed.value) : undefined,
          });
        }

        case 'bary_verify_scene': {
          const raw = unwrapRawIR(args.ir);
          const opts = (args.options as VerifyOptions | undefined) ?? {};
          const report = verifySceneIR(raw, opts);
          return okTool(report);
        }

        case 'bary_autofix_scene': {
          const raw = unwrapRawIR(args.ir);
          const opts = (args.options as AutoFixOptions | undefined) ?? {};
          const result = autoFixSceneIR(raw, opts);
          return okTool({
            fixed: result.fixed,
            iterations: result.iterations,
            before: result.before,
            after: result.after,
            patches: result.patches,
            ir: result.ir,
            canonicalJson: serializeSceneIR(result.ir),
          });
        }

        case 'bary_diff_ir': {
          const before = parseSceneIR(args.before);
          const after = parseSceneIR(args.after);
          const diff = diffSceneIR(before, after);
          return okTool(diff);
        }

        case 'bary_patch_ir': {
          const ir = parseSceneIR(args.ir);
          const rawPatch = args.patch as BarySceneIRPatch | { ops: IRPatchOp[] } | IRPatchOp[] | undefined;
          if (!rawPatch) {
            return errTool('Missing required argument `patch`.');
          }
          const ops = Array.isArray(rawPatch) ? rawPatch : rawPatch.ops;
          if (!Array.isArray(ops)) {
            return errTool('`patch` must be an array of IRPatchOp or an object with `ops`.');
          }
          const updated = applySceneIRPatch(ir, ops);
          const validation = safeParseSceneIR(updated);
          return okTool({
            ir: updated,
            canonicalJson: serializeSceneIR(updated),
            appliedOps: ops.length,
            validation: {
              ok: validation.ok,
              errors: validation.errors,
              warnings: validation.warnings,
            },
          });
        }

        case 'bary_export_html': {
          const ir = parseSceneIR(args.ir);
          const exported = await exportSceneToHTMLWithMetrics(ir, {
            title: typeof args.title === 'string' ? args.title : undefined,
            includeVerifyReport:
              typeof args.includeVerifyReport === 'boolean' ? args.includeVerifyReport : undefined,
            initialCodeDrawerOpen:
              typeof args.initialCodeDrawerOpen === 'boolean' ? args.initialCodeDrawerOpen : undefined,
          });
          return okTool({
            html: exported.html,
            rawBytes: exported.rawBytes,
            gzipBytes: exported.gzipBytes,
            verifyPassed: exported.verifyReport.passed,
            verifyScore: exported.verifyReport.score,
          });
        }

        case 'bary_generate_demo_scene': {
          const variant: DemoSceneVariant = args.variant === 'broken' ? 'broken' : 'clean';
          const ir = generateDemoSceneIR(variant);
          const verify = verifySceneIR(ir);
          return okTool({
            variant,
            ir,
            canonicalJson: serializeSceneIR(ir),
            verify,
          });
        }

        case 'bary_inspect_scene': {
          const ir = parseSceneIR(args.ir);
          const worldGeos = computeWorldNodeGeometries(ir.nodes, new Set());
          const bMin: [number, number, number] = [Infinity, Infinity, Infinity];
          const bMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
          for (const g of worldGeos.values()) {
            if (!g.node.visible || !g.node.geometry) continue;
            for (let k = 0; k < 3; k++) {
              if (g.aabbMin[k] < bMin[k]) bMin[k] = g.aabbMin[k];
              if (g.aabbMax[k] > bMax[k]) bMax[k] = g.aabbMax[k];
            }
          }
          const hasBounds = Number.isFinite(bMin[0]);
          const activeCam = ir.cameras.find((c) => c.active) ?? ir.cameras[0] ?? null;
          return okTool({
            name: ir.meta.name,
            schema: ir.schema,
            version: ir.version,
            generator: ir.meta.generator,
            counts: {
              nodes: ir.nodes.length,
              visibleNodes: ir.nodes.filter((n) => n.visible).length,
              materials: ir.materials.length,
              textures: ir.textures?.length ?? 0,
              lights: ir.lights.length,
              cameras: ir.cameras.length,
              animations: ir.animations?.length ?? 0,
            },
            worldBounds: hasBounds ? { min: bMin, max: bMax } : null,
            activeCamera: activeCam
              ? {
                  id: activeCam.id,
                  projection: activeCam.projection ?? 'perspective',
                  position: activeCam.position,
                  target: activeCam.target,
                  fovDeg: activeCam.fovDeg,
                }
              : null,
            lights: ir.lights.map((l) => ({
              id: l.id,
              kind: l.kind,
              intensity: l.intensity,
              unit: l.unit ?? 'legacy',
            })),
            materials: ir.materials.map((m) => ({
              id: m.id,
              name: m.name,
              alphaMode: m.alphaMode ?? 'opaque',
              hasTextures: Boolean(
                m.albedoTextureId ||
                  m.normalTextureId ||
                  m.metallicRoughnessTextureId ||
                  m.emissiveTextureId ||
                  m.anisotropyTextureId,
              ),
            })),
          });
        }

        default:
          return errTool(`Unknown tool: "${name}".`);
      }
    } catch (err) {
      return errTool(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Handles a single JSON-RPC 2.0 request (object or raw JSON string).
   * Returns `null` for JSON-RPC notifications (requests without `id`).
   */
  async handleMessage(input: string | JsonRpcRequest): Promise<JsonRpcResponse | null> {
    let req: JsonRpcRequest;
    if (typeof input === 'string') {
      try {
        req = JSON.parse(input) as JsonRpcRequest;
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: `Parse error: ${err instanceof Error ? err.message : 'invalid JSON'}`,
          },
        };
      }
    } else {
      req = input;
    }

    if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: req && typeof req === 'object' && 'id' in req ? (req.id ?? null) : null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' },
      };
    }

    const isNotification = req.id === undefined;
    const id = req.id ?? null;

    switch (req.method) {
      case 'initialize': {
        const clientVersion =
          typeof req.params?.protocolVersion === 'string'
            ? req.params.protocolVersion
            : BARY_MCP_PROTOCOL_VERSION;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: clientVersion || BARY_MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: {
              name: this.serverName,
              version: this.serverVersion,
            },
          },
        };
      }

      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;

      case 'ping':
        return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

      case 'resources/list':
        return isNotification
          ? null
          : {
              jsonrpc: '2.0',
              id,
              result: { resources: this.listResources() },
            };

      case 'resources/read': {
        const uri = req.params?.uri;
        if (typeof uri !== 'string' || uri.length === 0) {
          return isNotification
            ? null
            : {
                jsonrpc: '2.0',
                id,
                error: { code: -32602, message: 'Missing required parameter `uri` in resources/read.' },
              };
        }
        const resource = this.readResource(uri);
        if (!resource) {
          return isNotification
            ? null
            : {
                jsonrpc: '2.0',
                id,
                error: { code: -32002, message: `Resource not found: ${uri}` },
              };
        }
        return isNotification
          ? null
          : {
              jsonrpc: '2.0',
              id,
              result: { contents: [resource] },
            };
      }

      case 'tools/list':
        return isNotification
          ? null
          : {
              jsonrpc: '2.0',
              id,
              result: { tools: this.listTools() },
            };

      case 'tools/call': {
        const toolName = req.params?.name;
        const toolArgs = (req.params?.arguments ?? {}) as Record<string, unknown>;
        if (typeof toolName !== 'string' || toolName.length === 0) {
          return isNotification
            ? null
            : {
                jsonrpc: '2.0',
                id,
                error: { code: -32602, message: 'Missing required parameter `name` in tools/call.' },
              };
        }
        const toolResult = await this.callTool(toolName, toolArgs);
        return isNotification ? null : { jsonrpc: '2.0', id, result: toolResult };
      }

      default:
        return isNotification
          ? null
          : {
              jsonrpc: '2.0',
              id,
              error: { code: -32601, message: `Method not found: ${req.method}` },
            };
    }
  }
}

export type FramingMode = 'ndjson' | 'content-length';

/**
 * Stateful stream framing parser supporting both modern MCP newline-delimited JSON (NDJSON)
 * and `Content-Length: N\r\n\r\n` LSP-style headers.
 */
export class McpStreamFramingParser {
  private buffer = '';
  detectedMode: FramingMode = 'ndjson';

  feed(chunk: string): string[] {
    this.buffer += chunk;
    const messages: string[] = [];

    while (this.buffer.length > 0) {
      const trimmedLead = this.buffer.trimStart();
      if (trimmedLead.length === 0) {
        this.buffer = '';
        break;
      }

      if (/^(?:Content-Length|Content-Type)\s*:/i.test(trimmedLead)) {
        this.detectedMode = 'content-length';
        this.buffer = trimmedLead;
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        const altEnd = headerEnd >= 0 ? headerEnd : this.buffer.indexOf('\n\n');
        const sepLen = headerEnd >= 0 ? 4 : 2;
        if (altEnd < 0) break;

        const header = this.buffer.slice(0, altEnd);
        const match = /Content-Length\s*:\s*(\d+)/i.exec(header);
        if (!match) {
          this.buffer = this.buffer.slice(altEnd + sepLen);
          continue;
        }
        const byteLen = Number(match[1]);
        const bodyStart = altEnd + sepLen;
        const encoder = new TextEncoder();
        const remainingBytes = encoder.encode(this.buffer.slice(bodyStart));
        if (remainingBytes.byteLength < byteLen) break;

        const decoder = new TextDecoder();
        const bodyStr = decoder.decode(remainingBytes.subarray(0, byteLen));
        const restStr = decoder.decode(remainingBytes.subarray(byteLen));
        messages.push(bodyStr);
        this.buffer = restStr;
      } else {
        const nl = this.buffer.indexOf('\n');
        if (nl < 0) break;
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line.length > 0) {
          messages.push(line);
        }
      }
    }

    return messages;
  }

  flush(): string[] {
    const rest = this.buffer.trim();
    this.buffer = '';
    if (rest.length > 0 && !/^Content-Length\s*:/i.test(rest)) {
      return [rest];
    }
    return [];
  }
}

export function formatMcpResponse(response: JsonRpcResponse, mode: FramingMode): string {
  const payload = JSON.stringify(response);
  if (mode === 'content-length') {
    const byteLen = new TextEncoder().encode(payload).byteLength;
    return `Content-Length: ${byteLen}\r\n\r\n${payload}`;
  }
  return `${payload}\n`;
}
