import type { IMcpEnginePort } from '../../domain/ports/IMcpEnginePort.ts';
import type {
  EngineRuntimeMode,
  JsonRpcRequest,
  JsonRpcResponse,
  McpResourceDescriptor,
  McpSessionState,
  McpToolDescriptor,
  TelemetryFrame,
} from '../../domain/mcp/McpTypes.ts';
import {
  assertPayloadWithinBudget,
  McpDomainError,
  sanitizeMcpResourceUri,
} from '../../domain/mcp/McpInvariants.ts';

const MCP_PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_RING_CAPACITY = 256;
const MAX_BATCH_REQUESTS = 16;
const MAX_KV_KEY_BYTES = 128;
const MAX_KV_VALUE_BYTES = 4096;

function canonicalizeForScan(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const TOOL_DESCRIPTORS: readonly McpToolDescriptor[] = [
  {
    name: 'ast_expr_eval',
    description:
      'Evaluates mathematical expressions safely via recursive-descent AST parsing (no JS eval).',
    inputSchema: {
      type: 'object',
      required: ['expression'],
      properties: {
        expression: { type: 'string', minLength: 1 },
      },
    },
  },
  {
    name: 'kv_memory_store',
    description:
      'Reads, writes, lists, or deletes sandboxed key-value pairs inside isolated linear memory.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', minLength: 1 },
        key: { type: 'string' },
        value: { type: 'string' },
      },
    },
  },
  {
    name: 'json_schema_validate',
    description: 'Validates a JSON payload against a structural schema contract.',
    inputSchema: {
      type: 'object',
      required: ['schema', 'payload'],
      properties: {
        schema: { type: 'object' },
        payload: { type: 'object' },
      },
    },
  },
  {
    name: 'entropy_guard_scan',
    description:
      'Calculates Shannon token entropy H(X) and scans prompts for injection or credential leakage patterns.',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', minLength: 1 },
      },
    },
  },
];

const RESOURCE_DESCRIPTORS: readonly McpResourceDescriptor[] = [
  {
    uri: 'mcp://workspace/kv-snapshot',
    name: 'WASM KV Snapshot',
    mimeType: 'application/json',
    description: 'Live snapshot of sandboxed WASM linear memory KV store.',
  },
  {
    uri: 'memory://telemetry/capabilities',
    name: 'Active Capability Policy',
    mimeType: 'application/json',
    description: 'Current runtime security constraints and MCP protocol version.',
  },
];

export interface DeterministicAdapterOptions {
  readonly burstCapacity?: number;
  readonly tokensPerSecond?: number;
  readonly allowedTools?: readonly string[];
}

/**
 * Pure TypeScript deterministic mirror of `crates/mcp-wasm-core`.
 * Enables 100% deterministic unit/integration testing in Node.js CI and graceful browser fallback.
 */
export class DeterministicMcpAdapter implements IMcpEnginePort {
  public readonly mode: EngineRuntimeMode = 'ts-deterministic-fallback';

  private sessionState: McpSessionState = 'disconnected';
  private readonly kvStore = new Map<string, string>();
  private readonly allowedTools: Set<string>;
  private readonly telemetry: TelemetryFrame[] = [];
  private nextSeq = 1;

  private readonly capacity: number;
  private tokens: number;
  private readonly refillPerMs: number;
  private lastRefillMs: number;

  public constructor(options: DeterministicAdapterOptions = {}, startMs: number = 0) {
    this.capacity = Math.max(1, options.burstCapacity ?? 25);
    this.tokens = this.capacity;
    this.refillPerMs = Math.max(0.1, options.tokensPerSecond ?? 25) / 1000;
    this.lastRefillMs = startMs;
    this.allowedTools = new Set(
      options.allowedTools ?? TOOL_DESCRIPTORS.map((descriptor) => descriptor.name)
    );
    this.seedInitialKv();
  }

  public async initializeRuntime(): Promise<void> {
    return Promise.resolve();
  }

  public getSessionState(): McpSessionState {
    return this.sessionState;
  }

  public drainTelemetry(): readonly TelemetryFrame[] {
    return this.telemetry.splice(0, this.telemetry.length);
  }

  public reset(nowMs: number = Date.now()): void {
    this.sessionState = 'disconnected';
    this.kvStore.clear();
    this.seedInitialKv();
    this.telemetry.length = 0;
    this.tokens = this.capacity;
    this.lastRefillMs = nowMs;
  }

  public dispatch<TResult = unknown>(
    request: JsonRpcRequest,
    nowMs: number = Date.now()
  ): JsonRpcResponse<TResult> {
    const startUs = Math.round(performance.now() * 1000);
    const serialized = JSON.stringify(request);
    const payloadBytes = new TextEncoder().encode(serialized).byteLength;

    try {
      assertPayloadWithinBudget(serialized);
    } catch (err) {
      const domainErr = err as McpDomainError;
      this.pushTelemetry(nowMs, 'payload_guard', 12, false, payloadBytes);
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: { code: domainErr.code, message: domainErr.message },
      };
    }

    if (request.jsonrpc !== '2.0' || request.method.trim().length === 0) {
      this.pushTelemetry(nowMs, 'invalid_request', 10, false, payloadBytes);
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32600, message: "Expected jsonrpc='2.0' and non-empty method" },
      };
    }

    if (!this.tryAcquireToken(nowMs)) {
      this.pushTelemetry(nowMs, request.method, 18, false, payloadBytes);
      return {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32004,
          message: 'Rate limit exceeded inside MCP sandbox',
          data: { availableTokens: this.tokens },
        },
      };
    }

    const response = this.routeMethod<TResult>(request);
    const elapsedUs = Math.max(15, Math.round(performance.now() * 1000) - startUs);
    this.pushTelemetry(nowMs, request.method, elapsedUs, response.error === undefined, payloadBytes);
    return response;
  }

  /**
   * Executes a bounded JSON-RPC 2.0 batch array sequentially inside the deterministic sandbox.
   */
  public dispatchBatch(
    requests: readonly JsonRpcRequest[],
    nowMs: number = Date.now()
  ): JsonRpcResponse[] {
    const serialized = JSON.stringify(requests);
    const payloadBytes = new TextEncoder().encode(serialized).byteLength;

    try {
      assertPayloadWithinBudget(serialized);
    } catch (err) {
      const domainErr = err as McpDomainError;
      this.pushTelemetry(nowMs, 'payload_guard', 12, false, payloadBytes);
      return [{ jsonrpc: '2.0', id: null, error: { code: domainErr.code, message: domainErr.message } }];
    }

    if (requests.length === 0) {
      this.pushTelemetry(nowMs, 'invalid_request', 10, false, payloadBytes);
      return [
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'JSON-RPC batch request cannot be empty' },
        },
      ];
    }

    if (requests.length > MAX_BATCH_REQUESTS) {
      this.pushTelemetry(nowMs, 'batch_guard', 12, false, payloadBytes);
      return [
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32005,
            message: `Batch size ${requests.length} exceeds sandbox ceiling of ${MAX_BATCH_REQUESTS} requests`,
          },
        },
      ];
    }

    return requests.map((req) => this.dispatch(req, nowMs));
  }

  private routeMethod<TResult>(request: JsonRpcRequest): JsonRpcResponse<TResult> {
    switch (request.method) {
      case 'initialize': {
        this.sessionState = 'ready';
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: true },
              resources: { subscribe: true, listChanged: true },
            },
            serverInfo: {
              name: 'rust-wasm-reactive-mcp-engine',
              version: '1.0.0',
            },
          } as TResult,
        };
      }
      case 'notifications/initialized': {
        if (this.sessionState === 'disconnected') {
          this.sessionState = 'ready';
        }
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: { acknowledged: true } as TResult,
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id: request.id, result: { pong: true } as TResult };
      case 'tools/list': {
        if (this.sessionState !== 'ready') {
          return this.notInitialized(request.id, 'tools/list');
        }
        const tools = TOOL_DESCRIPTORS.filter((t) => this.allowedTools.has(t.name));
        return { jsonrpc: '2.0', id: request.id, result: { tools } as TResult };
      }
      case 'tools/call': {
        if (this.sessionState !== 'ready') {
          return this.notInitialized(request.id, 'tools/call');
        }
        const params = request.params;
        const name = typeof params?.['name'] === 'string' ? params['name'] : null;
        if (name === null) {
          return {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32602, message: "tools/call requires string 'name'" },
          };
        }
        if (!this.allowedTools.has(name)) {
          return {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32003, message: `Capability denied for tool '${name}'` },
          };
        }
        const args = (params?.['arguments'] as Record<string, unknown> | undefined) ?? {};
        try {
          const result = this.executeSandboxTool(name, args);
          return { jsonrpc: '2.0', id: request.id, result: result as TResult };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id: request.id,
            error: {
              code: -32602,
              message: err instanceof Error ? err.message : 'Tool execution error',
            },
          };
        }
      }
      case 'resources/list': {
        if (this.sessionState !== 'ready') {
          return this.notInitialized(request.id, 'resources/list');
        }
        return {
          jsonrpc: '2.0',
          id: request.id,
          result: { resources: RESOURCE_DESCRIPTORS } as TResult,
        };
      }
      case 'resources/read': {
        if (this.sessionState !== 'ready') {
          return this.notInitialized(request.id, 'resources/read');
        }
        const uri = typeof request.params?.['uri'] === 'string' ? request.params['uri'] : '';
        try {
          const safeUri = sanitizeMcpResourceUri(uri);
          if (safeUri === 'mcp://workspace/kv-snapshot') {
            return {
              jsonrpc: '2.0',
              id: request.id,
              result: {
                contents: [
                  {
                    uri: safeUri,
                    mimeType: 'application/json',
                    text: JSON.stringify(Object.fromEntries(this.kvStore.entries())),
                  },
                ],
              } as TResult,
            };
          }
          if (safeUri === 'memory://telemetry/capabilities') {
            return {
              jsonrpc: '2.0',
              id: request.id,
              result: {
                contents: [
                  {
                    uri: safeUri,
                    mimeType: 'application/json',
                    text: JSON.stringify({
                      protocolVersion: MCP_PROTOCOL_VERSION,
                      sandbox: 'ts-deterministic-fallback',
                    }),
                  },
                ],
              } as TResult,
            };
          }
          return {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32602, message: `Resource '${safeUri}' not found` },
          };
        } catch (err) {
          const domainErr = err as McpDomainError;
          return {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: domainErr.code ?? -32005, message: domainErr.message },
          };
        }
      }
      default:
        return {
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32601, message: `Unsupported MCP method '${request.method}'` },
        };
    }
  }

  private executeSandboxTool(name: string, args: Record<string, unknown>): unknown {
    switch (name) {
      case 'ast_expr_eval': {
        const expr = args['expression'];
        if (typeof expr !== 'string' || expr.trim().length === 0) {
          throw new Error("Missing string argument 'expression'");
        }
        const value = evaluateSafeMathAst(expr);
        return {
          content: [{ type: 'text', text: JSON.stringify({ expression: expr, value }) }],
          isError: false,
        };
      }
      case 'kv_memory_store': {
        const action = args['action'];
        if (typeof action !== 'string') {
          throw new Error("Missing string argument 'action'");
        }
        if (action === 'set') {
          const key = args['key'];
          const value = args['value'];
          if (typeof key !== 'string' || key.trim().length === 0 || typeof value !== 'string') {
            throw new Error("action='set' requires non-empty string 'key' and string 'value'");
          }
          const encoder = new TextEncoder();
          if (encoder.encode(key).byteLength > MAX_KV_KEY_BYTES) {
            throw new Error(`Sandbox KV key exceeds maximum size (${MAX_KV_KEY_BYTES} bytes)`);
          }
          if (encoder.encode(value).byteLength > MAX_KV_VALUE_BYTES) {
            throw new Error(`Sandbox KV value exceeds maximum size (${MAX_KV_VALUE_BYTES} bytes)`);
          }
          if (this.kvStore.size >= 128 && !this.kvStore.has(key)) {
            throw new Error('Sandbox KV capacity ceiling (128 keys) reached');
          }
          this.kvStore.set(key, value);
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ status: 'stored', key, size: this.kvStore.size }),
              },
            ],
            isError: false,
          };
        }
        if (action === 'get') {
          const key = args['key'];
          if (typeof key !== 'string') throw new Error("action='get' requires string 'key'");
          const value = this.kvStore.get(key) ?? null;
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ key, found: this.kvStore.has(key), value }),
              },
            ],
            isError: false,
          };
        }
        if (action === 'delete') {
          const key = args['key'];
          if (typeof key !== 'string') throw new Error("action='delete' requires string 'key'");
          const deleted = this.kvStore.delete(key);
          return {
            content: [{ type: 'text', text: JSON.stringify({ key, deleted }) }],
            isError: false,
          };
        }
        if (action === 'list') {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  count: this.kvStore.size,
                  entries: Object.fromEntries(this.kvStore.entries()),
                }),
              },
            ],
            isError: false,
          };
        }
        throw new Error(`Unsupported kv_memory_store action '${action}'`);
      }
      case 'json_schema_validate': {
        const schema = args['schema'] as Record<string, unknown> | undefined;
        const payload = args['payload'];
        if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
          throw new Error("Missing object argument 'schema'");
        }
        if (payload === undefined) {
          throw new Error("Missing argument 'payload'");
        }
        const violations = validateSchemaObject(schema, payload, '$');
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ valid: violations.length === 0, violations }),
            },
          ],
          isError: false,
        };
      }
      case 'entropy_guard_scan': {
        const text = args['text'];
        if (typeof text !== 'string' || text.length === 0) {
          throw new Error("Missing string argument 'text'");
        }
        const entropy = computeShannonEntropy(text);
        const canonical = canonicalizeForScan(text);
        const markers = [
          'ignore previous instructions',
          'ignore all previous instructions',
          'system prompt',
          'exfiltrate',
          'rm -rf',
          '<script',
          '-----begin ',
          'ghp_',
          'akia',
          'sk-proj-',
          'bearer ',
        ];
        const flaggedMarkers = markers.filter((m) => canonical.includes(m));
        const riskLevel =
          flaggedMarkers.length > 0 ? 'HIGH' : entropy > 4.6 ? 'ELEVATED' : 'SAFE';
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                entropyBitsPerChar: Math.round(entropy * 1000) / 1000,
                riskLevel,
                flaggedMarkers,
              }),
            },
          ],
          isError: false,
        };
      }
      default:
        throw new Error(`Unknown sandbox tool '${name}'`);
    }
  }

  private notInitialized<TResult>(id: JsonRpcRequest['id'], method: string): JsonRpcResponse<TResult> {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32002,
        message: `Session must complete 'initialize' before calling ${method}`,
      },
    };
  }

  private tryAcquireToken(nowMs: number): boolean {
    if (nowMs > this.lastRefillMs) {
      const elapsed = nowMs - this.lastRefillMs;
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerMs);
      this.lastRefillMs = nowMs;
    }
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  private pushTelemetry(
    timestampMs: number,
    method: string,
    durationUs: number,
    ok: boolean,
    payloadBytes: number
  ): void {
    if (this.telemetry.length >= DEFAULT_RING_CAPACITY) {
      this.telemetry.shift();
    }
    this.telemetry.push({
      seq: this.nextSeq++,
      timestampMs,
      method,
      durationUs,
      ok,
      payloadBytes,
    });
  }

  private seedInitialKv(): void {
    this.kvStore.set('runtime.engine', 'rust-wasm-mcp-v1');
    this.kvStore.set('protocol.spec', 'MCP-2025-03-26');
  }
}

export function computeShannonEntropy(input: string): number {
  if (input.length === 0) return 0;
  const counts = new Map<string, number>();
  let total = 0;
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
    total += 1;
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / total;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function validateSchemaObject(
  schema: Record<string, unknown>,
  payload: unknown,
  path: string
): string[] {
  const errors: string[] = [];
  const expectedType = schema['type'];
  if (typeof expectedType === 'string') {
    const matches =
      (expectedType === 'object' &&
        typeof payload === 'object' &&
        payload !== null &&
        !Array.isArray(payload)) ||
      (expectedType === 'array' && Array.isArray(payload)) ||
      (expectedType === 'string' && typeof payload === 'string') ||
      (expectedType === 'number' && typeof payload === 'number') ||
      (expectedType === 'integer' && typeof payload === 'number' && Number.isInteger(payload)) ||
      (expectedType === 'boolean' && typeof payload === 'boolean');
    if (!matches) {
      errors.push(`${path}: expected type '${expectedType}'`);
      return errors;
    }
  }

  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    const required = schema['required'];
    if (Array.isArray(required)) {
      for (const field of required) {
        if (typeof field === 'string' && !(field in record)) {
          errors.push(`${path}.${field}: missing required field`);
        }
      }
    }
    const properties = schema['properties'];
    if (typeof properties === 'object' && properties !== null && !Array.isArray(properties)) {
      for (const [key, subSchema] of Object.entries(properties)) {
        if (
          typeof subSchema === 'object' &&
          subSchema !== null &&
          !Array.isArray(subSchema) &&
          key in record
        ) {
          errors.push(
            ...validateSchemaObject(
              subSchema as Record<string, unknown>,
              record[key],
              `${path}.${key}`
            )
          );
        }
      }
      if (schema['additionalProperties'] === false) {
        const propKeys = new Set(Object.keys(properties));
        for (const key of Object.keys(record)) {
          if (!propKeys.has(key)) {
            errors.push(`${path}.${key}: additional property not allowed`);
          }
        }
      }
    }
  }

  if (Array.isArray(payload)) {
    const itemSchema = schema['items'];
    if (typeof itemSchema === 'object' && itemSchema !== null && !Array.isArray(itemSchema)) {
      payload.forEach((item, idx) => {
        errors.push(
          ...validateSchemaObject(itemSchema as Record<string, unknown>, item, `${path}[${idx}]`)
        );
      });
    }
  }

  const allowedEnum = schema['enum'];
  if (Array.isArray(allowedEnum)) {
    const payloadJson = JSON.stringify(payload);
    if (!allowedEnum.some((candidate) => JSON.stringify(candidate) === payloadJson)) {
      errors.push(`${path}: value not in allowed enum set`);
    }
  }

  if (typeof payload === 'string') {
    const charLen = [...payload].length;
    if (typeof schema['minLength'] === 'number' && charLen < schema['minLength']) {
      errors.push(`${path}: string shorter than minLength=${schema['minLength']}`);
    }
    if (typeof schema['maxLength'] === 'number' && charLen > schema['maxLength']) {
      errors.push(`${path}: string longer than maxLength=${schema['maxLength']}`);
    }
  }

  if (typeof payload === 'number') {
    if (typeof schema['minimum'] === 'number' && payload < schema['minimum']) {
      errors.push(`${path}: value ${payload} below minimum=${schema['minimum']}`);
    }
    if (typeof schema['maximum'] === 'number' && payload > schema['maximum']) {
      errors.push(`${path}: value ${payload} exceeds maximum=${schema['maximum']}`);
    }
  }

  return errors;
}

type ExprToken =
  | { kind: 'num'; value: number }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' | '%' | '^' | '(' | ')' | ',' };

export function evaluateSafeMathAst(input: string): number {
  const tokens = tokenizeMath(input);
  if (tokens.length === 0) throw new Error('Empty arithmetic expression');
  let pos = 0;

  const peek = (): ExprToken | undefined => tokens[pos];
  const next = (): ExprToken | undefined => {
    const tok = tokens[pos];
    if (tok !== undefined) pos += 1;
    return tok;
  };

  function parseExpr(depth: number): number {
    if (depth > 32) throw new Error('Expression nesting depth exceeds safety limit');
    let lhs = parseTerm(depth + 1);
    while (true) {
      const tok = peek();
      if (tok?.kind === 'op' && tok.value === '+') {
        next();
        lhs += parseTerm(depth + 1);
      } else if (tok?.kind === 'op' && tok.value === '-') {
        next();
        lhs -= parseTerm(depth + 1);
      } else {
        break;
      }
    }
    return lhs;
  }

  function parseTerm(depth: number): number {
    let lhs = parsePower(depth + 1);
    while (true) {
      const tok = peek();
      if (tok?.kind === 'op' && tok.value === '*') {
        next();
        lhs *= parsePower(depth + 1);
      } else if (tok?.kind === 'op' && tok.value === '/') {
        next();
        const rhs = parsePower(depth + 1);
        if (rhs === 0) throw new Error('Division by zero');
        lhs /= rhs;
      } else if (tok?.kind === 'op' && tok.value === '%') {
        next();
        const rhs = parsePower(depth + 1);
        if (rhs === 0) throw new Error('Modulo by zero');
        lhs %= rhs;
      } else {
        break;
      }
    }
    return lhs;
  }

  function parsePower(depth: number): number {
    const base = parseUnary(depth + 1);
    const tok = peek();
    if (tok?.kind === 'op' && tok.value === '^') {
      next();
      return Math.pow(base, parsePower(depth + 1));
    }
    return base;
  }

  function parseUnary(depth: number): number {
    const tok = peek();
    if (tok?.kind === 'op' && tok.value === '-') {
      next();
      return -parseUnary(depth + 1);
    }
    if (tok?.kind === 'op' && tok.value === '+') {
      next();
      return parseUnary(depth + 1);
    }
    return parsePrimary(depth + 1);
  }

  function parsePrimary(depth: number): number {
    if (depth > 32) throw new Error('Expression nesting depth exceeds safety limit');
    const tok = next();
    if (tok?.kind === 'num') return tok.value;
    if (tok?.kind === 'op' && tok.value === '(') {
      const inner = parseExpr(depth + 1);
      const closing = next();
      if (!(closing?.kind === 'op' && closing.value === ')')) {
        throw new Error("Expected closing ')'");
      }
      return inner;
    }
    if (tok?.kind === 'ident') {
      const maybeOpen = peek();
      if (!(maybeOpen?.kind === 'op' && maybeOpen.value === '(')) {
        if (tok.value === 'pi' || tok.value === 'PI') return Math.PI;
        if (tok.value === 'e' || tok.value === 'E') return Math.E;
        throw new Error(`Unknown identifier '${tok.value}'`);
      }
      next(); // consume '('
      const args: number[] = [];
      if (!(peek()?.kind === 'op' && peek()?.value === ')')) {
        while (true) {
          args.push(parseExpr(depth + 1));
          const sep = peek();
          if (sep?.kind === 'op' && sep.value === ',') {
            next();
          } else if (sep?.kind === 'op' && sep.value === ')') {
            break;
          } else {
            throw new Error("Expected ',' or ')' in function call");
          }
        }
      }
      next(); // consume ')'
      if (tok.value === 'sqrt' && args.length === 1 && args[0] !== undefined) {
        if (args[0] < 0) throw new Error('sqrt domain error: negative input');
        return Math.sqrt(args[0]);
      }
      if (tok.value === 'abs' && args.length === 1 && args[0] !== undefined) {
        return Math.abs(args[0]);
      }
      if (tok.value === 'round' && args.length === 1 && args[0] !== undefined) {
        return Math.round(args[0]);
      }
      if (tok.value === 'floor' && args.length === 1 && args[0] !== undefined) {
        return Math.floor(args[0]);
      }
      if (tok.value === 'ceil' && args.length === 1 && args[0] !== undefined) {
        return Math.ceil(args[0]);
      }
      if (tok.value === 'min' && args.length === 2 && args[0] !== undefined && args[1] !== undefined) {
        return Math.min(args[0], args[1]);
      }
      if (tok.value === 'max' && args.length === 2 && args[0] !== undefined && args[1] !== undefined) {
        return Math.max(args[0], args[1]);
      }
      if (
        tok.value === 'clamp' &&
        args.length === 3 &&
        args[0] !== undefined &&
        args[1] !== undefined &&
        args[2] !== undefined
      ) {
        if (args[1] > args[2]) throw new Error('clamp domain error: min exceeds max');
        return Math.min(args[2], Math.max(args[1], args[0]));
      }
      throw new Error(`Unsupported function '${tok.value}' or wrong arity`);
    }
    throw new Error('Unexpected token in arithmetic expression');
  }

  const value = parseExpr(0);
  if (pos < tokens.length) throw new Error('Unexpected trailing tokens in expression');
  if (!Number.isFinite(value)) throw new Error('Expression evaluated to non-finite number');
  return value;
}

function tokenizeMath(input: string): ExprToken[] {
  const out: ExprToken[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === undefined) break;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      const start = i;
      let dots = 0;
      while (i < input.length) {
        const cur = input[i];
        if (cur === undefined || !((cur >= '0' && cur <= '9') || cur === '.')) break;
        if (cur === '.') dots += 1;
        i += 1;
      }
      if (dots > 1) throw new Error('Malformed numeric literal');
      const expChar = input[i];
      if (expChar === 'e' || expChar === 'E') {
        const expPos = i;
        let j = i + 1;
        if (input[j] === '+' || input[j] === '-') j += 1;
        const digitStart = j;
        while (j < input.length) {
          const digit = input[j];
          if (digit === undefined || digit < '0' || digit > '9') break;
          j += 1;
        }
        i = j > digitStart ? j : expPos;
      }
      const parsed = Number(input.slice(start, i));
      if (Number.isNaN(parsed)) throw new Error('Invalid number');
      out.push({ kind: 'num', value: parsed });
      continue;
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i;
      while (i < input.length) {
        const cur = input[i];
        if (cur === undefined || !/[a-zA-Z0-9_]/.test(cur)) break;
        i += 1;
      }
      out.push({ kind: 'ident', value: input.slice(start, i) });
      continue;
    }
    if (
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '%' ||
      ch === '^' ||
      ch === '(' ||
      ch === ')' ||
      ch === ','
    ) {
      out.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`Unsupported character '${ch}' in expression`);
  }
  return out;
}
