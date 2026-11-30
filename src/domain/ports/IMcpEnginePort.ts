import type {
  EngineRuntimeMode,
  JsonRpcRequest,
  JsonRpcResponse,
  McpSessionState,
  TelemetryFrame,
} from '../mcp/McpTypes.ts';

/**
 * Hexagonal Port decoupling Application Use Cases from the underlying WASM or TS Fallback runtime.
 */
export interface IMcpEnginePort {
  readonly mode: EngineRuntimeMode;
  initializeRuntime(): Promise<void>;
  getSessionState(): McpSessionState;
  dispatch<TResult = unknown>(request: JsonRpcRequest, nowMs?: number): JsonRpcResponse<TResult>;
  drainTelemetry(): readonly TelemetryFrame[];
  reset(nowMs?: number): void;
}
