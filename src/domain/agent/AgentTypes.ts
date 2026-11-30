export type AgentPhase = 'thought' | 'action' | 'observation' | 'synthesis' | 'blocked';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface AgentTraceStep {
  readonly stepIndex: number;
  readonly phase: AgentPhase;
  readonly title: string;
  readonly detail: string;
  readonly toolName?: string;
  readonly toolArgs?: Record<string, unknown>;
  readonly durationUs: number;
  readonly timestampMs: number;
}

export interface AgentRunResult {
  readonly goal: string;
  readonly completed: boolean;
  readonly summary: string;
  readonly steps: readonly AgentTraceStep[];
  readonly totalDurationUs: number;
}
