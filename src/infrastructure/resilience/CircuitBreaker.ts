import type { CircuitState } from '../../domain/agent/AgentTypes.ts';

export interface CircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly resetTimeoutMs: number;
}

/**
 * Deterministic Three-State Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN)
 * protecting agentic tool invocations against cascading failures.
 */
export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private openedAtMs = 0;
  private readonly config: CircuitBreakerConfig;

  public constructor(config: CircuitBreakerConfig = { failureThreshold: 3, resetTimeoutMs: 5_000 }) {
    this.config = config;
  }

  public getState(nowMs: number = Date.now()): CircuitState {
    if (this.state === 'OPEN' && nowMs - this.openedAtMs >= this.config.resetTimeoutMs) {
      this.state = 'HALF_OPEN';
    }
    return this.state;
  }

  public allowRequest(nowMs: number = Date.now()): boolean {
    const current = this.getState(nowMs);
    return current === 'CLOSED' || current === 'HALF_OPEN';
  }

  public recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.state = 'CLOSED';
  }

  public recordFailure(nowMs: number = Date.now()): void {
    this.consecutiveFailures += 1;
    if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= this.config.failureThreshold) {
      this.state = 'OPEN';
      this.openedAtMs = nowMs;
    }
  }

  public reset(): void {
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openedAtMs = 0;
  }
}
