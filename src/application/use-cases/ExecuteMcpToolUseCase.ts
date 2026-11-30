import type { IMcpEnginePort } from '../../domain/ports/IMcpEnginePort.ts';
import type {
  JsonRpcResponse,
  McpToolCallResult,
  McpToolDescriptor,
  WireLogEntry,
} from '../../domain/mcp/McpTypes.ts';
import { assertValidToolArguments } from '../../domain/mcp/McpInvariants.ts';
import { CircuitBreaker } from '../../infrastructure/resilience/CircuitBreaker.ts';

export interface ExecuteToolInput {
  readonly requestId: number;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly descriptor?: McpToolDescriptor;
  readonly nowMs?: number;
}

export interface ExecuteToolOutput {
  readonly response: JsonRpcResponse<McpToolCallResult>;
  readonly outboundLog: WireLogEntry;
  readonly inboundLog: WireLogEntry;
}

/**
 * Use Case: Enforces schema invariants and Circuit Breaker protection around every MCP tool call.
 */
export class ExecuteMcpToolUseCase {
  private readonly engine: IMcpEnginePort;
  private readonly breaker: CircuitBreaker;

  public constructor(engine: IMcpEnginePort, breaker: CircuitBreaker) {
    this.engine = engine;
    this.breaker = breaker;
  }

  public execute(input: ExecuteToolInput): ExecuteToolOutput {
    const nowMs = input.nowMs ?? Date.now();
    if (!this.breaker.allowRequest(nowMs)) {
      throw new Error(
        `CircuitBreaker is OPEN — protecting tool '${input.toolName}' until cooldown expires`
      );
    }

    if (input.descriptor !== undefined) {
      assertValidToolArguments(input.descriptor, input.args);
    }

    const req = {
      jsonrpc: '2.0' as const,
      id: input.requestId,
      method: 'tools/call',
      params: {
        name: input.toolName,
        arguments: input.args,
      },
    };

    const startUs = Math.round(performance.now() * 1000);
    const response = this.engine.dispatch<McpToolCallResult>(req, nowMs);
    const durationUs = Math.max(12, Math.round(performance.now() * 1000) - startUs);

    if (response.error !== undefined) {
      this.breaker.recordFailure(nowMs);
    } else {
      this.breaker.recordSuccess();
    }

    return {
      response,
      outboundLog: {
        id: `out-${input.requestId}-${nowMs}`,
        direction: 'outbound',
        timestampMs: nowMs,
        method: `tools/call:${input.toolName}`,
        payload: JSON.stringify(req),
        ok: true,
        durationUs: 0,
      },
      inboundLog: {
        id: `in-${input.requestId}-${nowMs}`,
        direction: 'inbound',
        timestampMs: nowMs,
        method: `tools/call:${input.toolName}`,
        payload: JSON.stringify(response),
        ok: response.error === undefined,
        durationUs,
      },
    };
  }
}
