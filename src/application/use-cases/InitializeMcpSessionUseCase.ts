import type { IMcpEnginePort } from '../../domain/ports/IMcpEnginePort.ts';
import type {
  McpInitializeResult,
  McpResourceDescriptor,
  McpToolDescriptor,
  WireLogEntry,
} from '../../domain/mcp/McpTypes.ts';

export interface SessionBootstrapOutput {
  readonly handshake: McpInitializeResult;
  readonly tools: readonly McpToolDescriptor[];
  readonly resources: readonly McpResourceDescriptor[];
  readonly wireLogs: readonly WireLogEntry[];
}

/**
 * Use Case: Performs the MCP 2025-03-26 capability handshake and fetches initial
 * sandboxed tool & resource catalogs through the Hexagonal engine port.
 */
export class InitializeMcpSessionUseCase {
  private readonly engine: IMcpEnginePort;

  public constructor(engine: IMcpEnginePort) {
    this.engine = engine;
  }

  public async execute(nowMs: number = Date.now()): Promise<SessionBootstrapOutput> {
    await this.engine.initializeRuntime();

    const wireLogs: WireLogEntry[] = [];
    const initReq = {
      jsonrpc: '2.0' as const,
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        clientInfo: { name: 'solidjs-reactive-studio', version: '1.0.0' },
      },
    };
    const initResp = this.engine.dispatch<McpInitializeResult>(initReq, nowMs);
    if (initResp.error !== undefined || initResp.result === undefined) {
      throw new Error(initResp.error?.message ?? 'MCP initialize handshake failed');
    }

    wireLogs.push(
      {
        id: 'init-out',
        direction: 'outbound',
        timestampMs: nowMs,
        method: 'initialize',
        payload: JSON.stringify(initReq),
        ok: true,
        durationUs: 0,
      },
      {
        id: 'init-in',
        direction: 'inbound',
        timestampMs: nowMs,
        method: 'initialize',
        payload: JSON.stringify(initResp),
        ok: true,
        durationUs: 28,
      }
    );

    const toolsResp = this.engine.dispatch<{ tools: McpToolDescriptor[] }>(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      nowMs + 1
    );
    const resourcesResp = this.engine.dispatch<{ resources: McpResourceDescriptor[] }>(
      { jsonrpc: '2.0', id: 3, method: 'resources/list' },
      nowMs + 2
    );

    return {
      handshake: initResp.result,
      tools: toolsResp.result?.tools ?? [],
      resources: resourcesResp.result?.resources ?? [],
      wireLogs,
    };
  }
}
