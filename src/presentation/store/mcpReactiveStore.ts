import { batch, createMemo, createSignal } from 'solid-js';
import type { AgentRunResult } from '../../domain/agent/AgentTypes.ts';
import type {
  EngineRuntimeMode,
  McpResourceDescriptor,
  McpSessionState,
  McpToolDescriptor,
  TelemetryFrame,
  WireLogEntry,
} from '../../domain/mcp/McpTypes.ts';
import type { IMcpEnginePort } from '../../domain/ports/IMcpEnginePort.ts';
import { ExecuteMcpToolUseCase } from '../../application/use-cases/ExecuteMcpToolUseCase.ts';
import { InitializeMcpSessionUseCase } from '../../application/use-cases/InitializeMcpSessionUseCase.ts';
import { RunAutonomousAgentUseCase } from '../../application/use-cases/RunAutonomousAgentUseCase.ts';
import { CircuitBreaker } from '../../infrastructure/resilience/CircuitBreaker.ts';

export interface McpReactiveStore {
  readonly runtimeMode: () => EngineRuntimeMode;
  readonly sessionState: () => McpSessionState;
  readonly protocolVersion: () => string;
  readonly tools: () => readonly McpToolDescriptor[];
  readonly resources: () => readonly McpResourceDescriptor[];
  readonly telemetryFrames: () => readonly TelemetryFrame[];
  readonly wireLogs: () => readonly WireLogEntry[];
  readonly lastAgentRun: () => AgentRunResult | null;
  readonly lastError: () => string | null;
  readonly avgLatencyUs: () => number;
  readonly successRatePct: () => number;
  bootstrapSession: (nowMs?: number) => Promise<void>;
  invokeTool: (toolName: string, args: Record<string, unknown>, nowMs?: number) => string;
  runAutonomousGoal: (goal: string, nowMs?: number) => AgentRunResult;
  readResource: (uri: string, nowMs?: number) => string;
  resetSession: (nowMs?: number) => Promise<void>;
}

/**
 * Fine-grained SolidJS signal store wrapping the Hexagonal MCP Use Cases.
 * Uses `batch()` so multi-signal telemetry updates trigger a single synchronous DOM propagation pass.
 */
export function createMcpReactiveStore(engine: IMcpEnginePort): McpReactiveStore {
  const breaker = new CircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 5_000 });
  const initUseCase = new InitializeMcpSessionUseCase(engine);
  const executeToolUseCase = new ExecuteMcpToolUseCase(engine, breaker);
  const agentUseCase = new RunAutonomousAgentUseCase(executeToolUseCase);

  let nextRequestId = 10;

  const [runtimeMode, setRuntimeMode] = createSignal<EngineRuntimeMode>(engine.mode);
  const [sessionState, setSessionState] = createSignal<McpSessionState>('disconnected');
  const [protocolVersion, setProtocolVersion] = createSignal<string>('2025-03-26');
  const [tools, setTools] = createSignal<readonly McpToolDescriptor[]>([]);
  const [resources, setResources] = createSignal<readonly McpResourceDescriptor[]>([]);
  const [telemetryFrames, setTelemetryFrames] = createSignal<readonly TelemetryFrame[]>([]);
  const [wireLogs, setWireLogs] = createSignal<readonly WireLogEntry[]>([]);
  const [lastAgentRun, setLastAgentRun] = createSignal<AgentRunResult | null>(null);
  const [lastError, setLastError] = createSignal<string | null>(null);

  const avgLatencyUs = createMemo(() => {
    const frames = telemetryFrames();
    if (frames.length === 0) return 0;
    const sum = frames.reduce((acc, frame) => acc + frame.durationUs, 0);
    return Math.round(sum / frames.length);
  });

  const successRatePct = createMemo(() => {
    const frames = telemetryFrames();
    if (frames.length === 0) return 100;
    const okCount = frames.filter((frame) => frame.ok).length;
    return Math.round((okCount / frames.length) * 100);
  });

  const syncTelemetry = (): void => {
    const drained = engine.drainTelemetry();
    if (drained.length > 0) {
      setTelemetryFrames((prev) => [...prev, ...drained].slice(-64));
    }
  };

  const bootstrapSession = async (nowMs: number = Date.now()): Promise<void> => {
    try {
      const output = await initUseCase.execute(nowMs);
      batch(() => {
        setRuntimeMode(engine.mode);
        setSessionState(engine.getSessionState());
        setProtocolVersion(output.handshake.protocolVersion);
        setTools(output.tools);
        setResources(output.resources);
        setWireLogs((prev) => [...prev, ...output.wireLogs].slice(-50));
        setLastError(null);
        syncTelemetry();
      });
    } catch (err) {
      setLastError(err instanceof Error ? err.message : 'Failed to initialize MCP session');
    }
  };

  const invokeTool = (
    toolName: string,
    args: Record<string, unknown>,
    nowMs: number = Date.now()
  ): string => {
    try {
      const descriptor = tools().find((t) => t.name === toolName);
      const output = executeToolUseCase.execute({
        requestId: nextRequestId++,
        toolName,
        args,
        ...(descriptor !== undefined ? { descriptor } : {}),
        nowMs,
      });

      const textOutput =
        output.response.error !== undefined
          ? `ERROR (${output.response.error.code}): ${output.response.error.message}`
          : (output.response.result?.content[0]?.text ?? '{}');

      batch(() => {
        setWireLogs((prev) => [...prev, output.outboundLog, output.inboundLog].slice(-50));
        setLastError(output.response.error?.message ?? null);
        syncTelemetry();
      });

      return textOutput;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tool execution failed';
      setLastError(msg);
      return `ERROR: ${msg}`;
    }
  };

  const runAutonomousGoal = (goal: string, nowMs: number = Date.now()): AgentRunResult => {
    const out = agentUseCase.run(goal, tools(), nextRequestId, nowMs);
    nextRequestId += 10;
    batch(() => {
      setLastAgentRun(out.result);
      setWireLogs((prev) => [...prev, ...out.wireLogs].slice(-50));
      setLastError(out.result.completed ? null : out.result.summary);
      syncTelemetry();
    });
    return out.result;
  };

  const readResource = (uri: string, nowMs: number = Date.now()): string => {
    const id = nextRequestId++;
    const req = {
      jsonrpc: '2.0' as const,
      id,
      method: 'resources/read',
      params: { uri },
    };
    const resp = engine.dispatch<{
      contents?: ReadonlyArray<{ uri: string; mimeType: string; text: string }>;
    }>(req, nowMs);

    const payloadText =
      resp.error !== undefined
        ? `ERROR (${resp.error.code}): ${resp.error.message}`
        : (resp.result?.contents?.[0]?.text ?? '{}');

    batch(() => {
      setWireLogs((prev) =>
        [
          ...prev,
          {
            id: `res-out-${id}`,
            direction: 'outbound' as const,
            timestampMs: nowMs,
            method: 'resources/read',
            payload: JSON.stringify(req),
            ok: true,
            durationUs: 0,
          },
          {
            id: `res-in-${id}`,
            direction: 'inbound' as const,
            timestampMs: nowMs,
            method: 'resources/read',
            payload: JSON.stringify(resp),
            ok: resp.error === undefined,
            durationUs: 19,
          },
        ].slice(-50)
      );
      setLastError(resp.error?.message ?? null);
      syncTelemetry();
    });
    return payloadText;
  };

  const resetSession = async (nowMs: number = Date.now()): Promise<void> => {
    engine.reset(nowMs);
    breaker.reset();
    batch(() => {
      setTelemetryFrames([]);
      setWireLogs([]);
      setLastAgentRun(null);
      setLastError(null);
      setSessionState('disconnected');
    });
    await bootstrapSession(nowMs + 1);
  };

  return {
    runtimeMode,
    sessionState,
    protocolVersion,
    tools,
    resources,
    telemetryFrames,
    wireLogs,
    lastAgentRun,
    lastError,
    avgLatencyUs,
    successRatePct,
    bootstrapSession,
    invokeTool,
    runAutonomousGoal,
    readResource,
    resetSession,
  };
}
