import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../../src/infrastructure/resilience/CircuitBreaker.ts';

describe('CircuitBreaker', () => {
  it('transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED across failure & cooldown boundaries', () => {
    const breaker = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 1_000 });

    expect(breaker.getState(100)).toBe('CLOSED');
    expect(breaker.allowRequest(100)).toBe(true);

    breaker.recordFailure(110);
    expect(breaker.getState(110)).toBe('CLOSED');

    breaker.recordFailure(120);
    expect(breaker.getState(120)).toBe('OPEN');
    expect(breaker.allowRequest(500)).toBe(false);

    // Cooldown elapsed
    expect(breaker.getState(1_120)).toBe('HALF_OPEN');
    expect(breaker.allowRequest(1_120)).toBe(true);

    breaker.recordSuccess();
    expect(breaker.getState(1_130)).toBe('CLOSED');
  });

  it('re-opens immediately if a probe fails in HALF_OPEN state', () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 500 });
    breaker.recordFailure(100);
    expect(breaker.getState(600)).toBe('HALF_OPEN');

    breaker.recordFailure(605);
    expect(breaker.getState(605)).toBe('OPEN');
    expect(breaker.allowRequest(700)).toBe(false);
  });
});
