import { onMount, Show, type Component } from 'solid-js';
import { McpWasmBridge } from '../infrastructure/wasm/McpWasmBridge.ts';
import { AgentConsole } from './components/AgentConsole.tsx';
import { ProtocolWireInspector } from './components/ProtocolWireInspector.tsx';
import { TelemetryHud } from './components/TelemetryHud.tsx';
import { ToolRegistryPanel } from './components/ToolRegistryPanel.tsx';
import { createMcpReactiveStore } from './store/mcpReactiveStore.ts';

export const App: Component = () => {
  const bridge = new McpWasmBridge();
  const store = createMcpReactiveStore(bridge);

  onMount(() => {
    void store.bootstrapSession();
  });

  return (
    <main class="studio-shell">
      <header class="hero-header">
        <div>
          <span class="eyebrow">WEEKLY DEEP TECH & AI LAB · WEEK 4</span>
          <h1>Rust Wasm Reactive MCP Engine</h1>
          <p class="subtitle">
            Sandboxed Model Context Protocol ({store.protocolVersion()}) runtime compiled from Rust to
            WebAssembly with fine-grained SolidJS signals.
          </p>
        </div>
        <div class="header-meta">
          <span class="pill">Author: @davhernandezgo</span>
          <span class="pill">Clean Architecture</span>
        </div>
      </header>

      <Show when={store.lastError()}>
        {(err) => (
          <div class="error-toast" role="alert">
            <strong>Guardrail Alert:</strong> {err()}
          </div>
        )}
      </Show>

      <TelemetryHud store={store} />

      <div class="workspace-grid">
        <AgentConsole store={store} />
        <ToolRegistryPanel store={store} />
      </div>

      <ProtocolWireInspector store={store} />
    </main>
  );
};

export default App;
