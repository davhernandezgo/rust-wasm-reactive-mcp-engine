import { createRoot } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { DeterministicMcpAdapter } from '../../src/infrastructure/wasm/DeterministicMcpAdapter.ts';
import { createMcpReactiveStore } from '../../src/presentation/store/mcpReactiveStore.ts';

describe('SolidJS Reactive MCP Store', () => {
  it('bootstraps session, updates signals & derived memos, and resets cleanly', async () => {
    await createRoot(async (dispose) => {
      const store = createMcpReactiveStore(new DeterministicMcpAdapter());
      expect(store.sessionState()).toBe('disconnected');

      await store.bootstrapSession(1_000);
      expect(store.sessionState()).toBe('ready');
      expect(store.tools().length).toBe(4);
      expect(store.resources().length).toBe(2);
      expect(store.successRatePct()).toBe(100);

      const output = store.invokeTool('ast_expr_eval', { expression: '5 * (2 + 4)' }, 1_050);
      expect(output).toContain('30');
      expect(store.telemetryFrames().length).toBeGreaterThanOrEqual(4);

      await store.resetSession(2_000);
      expect(store.sessionState()).toBe('ready');
      expect(store.lastAgentRun()).toBeNull();
      dispose();
    });
  });
});
