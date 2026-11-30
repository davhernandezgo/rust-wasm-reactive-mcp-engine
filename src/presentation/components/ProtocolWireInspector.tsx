import { For, type Component } from 'solid-js';
import type { McpReactiveStore } from '../store/mcpReactiveStore.ts';

interface ProtocolWireInspectorProps {
  store: McpReactiveStore;
}

export const ProtocolWireInspector: Component<ProtocolWireInspectorProps> = (props) => {
  return (
    <section class="panel wire-panel" aria-label="JSON-RPC 2.0 Wire Inspector">
      <div class="panel-header">
        <h2>JSON-RPC 2.0 Wire & Telemetry Stream</h2>
        <button
          type="button"
          class="btn-secondary"
          onClick={() => void props.store.resetSession()}
        >
          Reset Session
        </button>
      </div>

      <div class="wire-list">
        <For each={[...props.store.wireLogs()].reverse()}>
          {(entry) => (
            <div class={`wire-entry ${entry.direction}`}>
              <div class="wire-meta">
                <span class="wire-dir">{entry.direction === 'outbound' ? 'TX →' : '← RX'}</span>
                <strong>{entry.method}</strong>
                <span class={entry.ok ? 'wire-ok' : 'wire-err'}>
                  {entry.ok ? 'OK' : 'ERR'} · {entry.durationUs} µs
                </span>
              </div>
              <pre class="wire-payload">{entry.payload}</pre>
            </div>
          )}
        </For>
      </div>
    </section>
  );
};
