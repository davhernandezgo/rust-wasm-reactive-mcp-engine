import { createSignal, For, type Component } from 'solid-js';
import type { McpReactiveStore } from '../store/mcpReactiveStore.ts';

interface ToolRegistryPanelProps {
  store: McpReactiveStore;
}

export const ToolRegistryPanel: Component<ToolRegistryPanelProps> = (props) => {
  const [selectedTool, setSelectedTool] = createSignal<string>('ast_expr_eval');
  const [argsJson, setArgsJson] = createSignal<string>('{"expression": "sqrt(256) + 12 * 3"}');
  const [toolOutput, setToolOutput] = createSignal<string>('Ready to invoke sandboxed MCP tool.');

  const handleInvoke = (): void => {
    try {
      const parsed = JSON.parse(argsJson()) as Record<string, unknown>;
      const result = props.store.invokeTool(selectedTool(), parsed);
      setToolOutput(result);
    } catch (err) {
      setToolOutput(err instanceof Error ? `JSON Error: ${err.message}` : 'Invalid JSON');
    }
  };

  return (
    <section class="panel" aria-label="MCP Tool Registry">
      <div class="panel-header">
        <h2>Sandboxed MCP Tool Catalog</h2>
        <span class="badge">{props.store.tools().length} Tools</span>
      </div>

      <div class="tool-list">
        <For each={props.store.tools()}>
          {(tool) => (
            <button
              type="button"
              class={selectedTool() === tool.name ? 'tool-item active' : 'tool-item'}
              onClick={() => {
                setSelectedTool(tool.name);
                if (tool.name === 'ast_expr_eval') {
                  setArgsJson('{"expression": "sqrt(256) + 12 * 3"}');
                } else if (tool.name === 'kv_memory_store') {
                  setArgsJson('{"action": "list"}');
                } else if (tool.name === 'entropy_guard_scan') {
                  setArgsJson('{"text": "Validate clean telemetry pipeline"}');
                } else {
                  setArgsJson(
                    '{"schema": {"type": "object", "required": ["id"]}, "payload": {"id": "mcp-1"}}'
                  );
                }
              }}
            >
              <strong>{tool.name}</strong>
              <span>{tool.description}</span>
            </button>
          )}
        </For>
      </div>

      <div class="manual-invoke">
        <label class="field-label" for="tool-args">
          Arguments JSON ({selectedTool()})
        </label>
        <textarea
          id="tool-args"
          class="code-textarea"
          rows={3}
          value={argsJson()}
          onInput={(e) => setArgsJson(e.currentTarget.value)}
        />
        <div class="action-row">
          <button type="button" class="btn-primary" onClick={handleInvoke}>
            Dispatch tools/call
          </button>
          <button
            type="button"
            class="btn-secondary"
            onClick={() => setToolOutput(props.store.readResource('mcp://workspace/kv-snapshot'))}
          >
            Read KV Resource
          </button>
        </div>
        <pre class="output-box">{toolOutput()}</pre>
      </div>
    </section>
  );
};
