import { describe, expect, it } from 'vitest';
import {
  computeShannonEntropy,
  DeterministicMcpAdapter,
  evaluateSafeMathAst,
} from '../../src/infrastructure/wasm/DeterministicMcpAdapter.ts';

describe('DeterministicMcpAdapter', () => {
  it('rejects tools/list before initialize handshake (-32002)', () => {
    const adapter = new DeterministicMcpAdapter();
    const resp = adapter.dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 100);
    expect(resp.error?.code).toBe(-32002);
  });

  it('evaluates nested AST math expressions and catches division by zero', () => {
    expect(evaluateSafeMathAst('sqrt(144) + 3 * (4 + 2)')).toBe(30);
    expect(evaluateSafeMathAst('max(10, 2^4) - 6')).toBe(10);
    expect(() => evaluateSafeMathAst('10 / (3 - 3)')).toThrow(/Division by zero/);
    expect(computeShannonEntropy('aaaa')).toBe(0);
    expect(computeShannonEntropy('aB9$xQ2!mZ')).toBeGreaterThan(3.0);
  });

  it('enforces capability allowlists and token-bucket rate limiting', () => {
    const adapter = new DeterministicMcpAdapter(
      { burstCapacity: 2, tokensPerSecond: 1, allowedTools: ['ast_expr_eval'] },
      0
    );

    const init = adapter.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize' }, 10);
    expect(init.error).toBeUndefined();

    const denied = adapter.dispatch(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'kv_memory_store', arguments: { action: 'list' } },
      },
      10
    );
    expect(denied.error?.code).toBe(-32003);

    const limited = adapter.dispatch({ jsonrpc: '2.0', id: 3, method: 'ping' }, 10);
    expect(limited.error?.code).toBe(-32004);
  });

  it('reads sandboxed KV resource after mutation and drains telemetry frames', () => {
    const adapter = new DeterministicMcpAdapter();
    adapter.dispatch({ jsonrpc: '2.0', id: 1, method: 'initialize' }, 100);
    adapter.dispatch(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'kv_memory_store',
          arguments: { action: 'set', key: 'week', value: '4' },
        },
      },
      105
    );

    const readResp = adapter.dispatch<{ contents: Array<{ text: string }> }>(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'mcp://workspace/kv-snapshot' },
      },
      110
    );
    expect(readResp.result?.contents[0]?.text).toContain('"week":"4"');

    const frames = adapter.drainTelemetry();
    expect(frames.length).toBe(3);
    expect(adapter.drainTelemetry().length).toBe(0);
  });
});
