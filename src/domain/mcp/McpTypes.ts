export type JsonRpcId = number | string;

export type McpSessionState = 'disconnected' | 'initializing' | 'ready' | 'closed';

export type EngineRuntimeMode = 'rust-wasm' | 'ts-deterministic-fallback';

export interface JsonRpcRequest<TParams = Record<string, unknown>> {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params?: TParams;
}

export interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export interface JsonRpcResponse<TResult = unknown> {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId | null;
  readonly result?: TResult;
  readonly error?: JsonRpcError;
}

export interface McpToolSchema {
  readonly type: 'object';
  readonly required?: readonly string[];
  readonly properties: Record<string, {
    readonly type: string;
    readonly minLength?: number;
    readonly minimum?: number;
    readonly maximum?: number;
  }>;
}

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: McpToolSchema;
}

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly mimeType: string;
  readonly description: string;
}

export interface McpToolCallResult {
  readonly content: ReadonlyArray<{
    readonly type: 'text';
    readonly text: string;
  }>;
  readonly isError: boolean;
}

export interface McpInitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: {
    readonly tools: { readonly listChanged: boolean };
    readonly resources: { readonly subscribe: boolean; readonly listChanged: boolean };
  };
  readonly serverInfo: {
    readonly name: string;
    readonly version: string;
  };
}

export interface TelemetryFrame {
  readonly seq: number;
  readonly timestampMs: number;
  readonly method: string;
  readonly durationUs: number;
  readonly ok: boolean;
  readonly payloadBytes: number;
}

export interface WireLogEntry {
  readonly id: string;
  readonly direction: 'outbound' | 'inbound';
  readonly timestampMs: number;
  readonly method: string;
  readonly payload: string;
  readonly ok: boolean;
  readonly durationUs: number;
}
