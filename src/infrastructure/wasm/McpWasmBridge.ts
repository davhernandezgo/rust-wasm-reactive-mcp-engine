import type { IMcpEnginePort } from '../../domain/ports/IMcpEnginePort.ts';
import type {
  EngineRuntimeMode,
  JsonRpcRequest,
  JsonRpcResponse,
  McpSessionState,
  TelemetryFrame,
} from '../../domain/mcp/McpTypes.ts';
import { DeterministicMcpAdapter } from './DeterministicMcpAdapter.ts';

interface WasmBindgenEngineHandle {
  dispatch_json_rpc(requestJson: string, nowMs: number): string;
  drain_telemetry_json(): string;
  session_state(): string;
  reset(nowMs: number): void;
}

interface WasmBindgenBindingsModule {
  default?: (moduleOrPath?: string | URL) => Promise<unknown>;
  WasmMcpEngine: new (startMs: number) => WasmBindgenEngineHandle;
}

/**
 * Hexagonal Infrastructure Bridge that dynamically attempts to load the compiled
 * Rust `wasm-bindgen` artifact (`/wasm/mcp_wasm_core.js`), falling back cleanly
 * to `DeterministicMcpAdapter` if WebAssembly artifacts are absent (e.g. Node CI).
 */
export class McpWasmBridge implements IMcpEnginePort {
  private wasmHandle: WasmBindgenEngineHandle | null = null;
  private readonly fallback = new DeterministicMcpAdapter();
  private readonly wasmJsUrl: string;

  public constructor(wasmJsUrl: string = '/wasm/mcp_wasm_core.js') {
    this.wasmJsUrl = wasmJsUrl;
  }

  public get mode(): EngineRuntimeMode {
    return this.wasmHandle !== null ? 'rust-wasm' : 'ts-deterministic-fallback';
  }

  public async initializeRuntime(): Promise<void> {
    if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') {
      return;
    }
    try {
      const moduleLoader = new Function('u', 'return import(u)') as (
        url: string
      ) => Promise<WasmBindgenBindingsModule>;
      const mod = await moduleLoader(this.wasmJsUrl);
      if (typeof mod.default === 'function') {
        await mod.default();
      }
      if (typeof mod.WasmMcpEngine === 'function') {
        this.wasmHandle = new mod.WasmMcpEngine(Date.now());
      }
    } catch {
      this.wasmHandle = null;
    }
  }

  public getSessionState(): McpSessionState {
    if (this.wasmHandle === null) {
      return this.fallback.getSessionState();
    }
    const raw = this.wasmHandle.session_state().toLowerCase();
    if (raw === 'ready' || raw === 'initializing' || raw === 'closed') {
      return raw;
    }
    return 'disconnected';
  }

  public dispatch<TResult = unknown>(
    request: JsonRpcRequest,
    nowMs: number = Date.now()
  ): JsonRpcResponse<TResult> {
    if (this.wasmHandle === null) {
      return this.fallback.dispatch<TResult>(request, nowMs);
    }
    const rawResponse = this.wasmHandle.dispatch_json_rpc(JSON.stringify(request), nowMs);
    return JSON.parse(rawResponse) as JsonRpcResponse<TResult>;
  }

  public drainTelemetry(): readonly TelemetryFrame[] {
    if (this.wasmHandle === null) {
      return this.fallback.drainTelemetry();
    }
    const rawFrames = this.wasmHandle.drain_telemetry_json();
    return JSON.parse(rawFrames) as TelemetryFrame[];
  }

  public reset(nowMs: number = Date.now()): void {
    if (this.wasmHandle === null) {
      this.fallback.reset(nowMs);
      return;
    }
    this.wasmHandle.reset(nowMs);
  }
}
