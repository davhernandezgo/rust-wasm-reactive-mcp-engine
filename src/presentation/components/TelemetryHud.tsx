import type { Component } from 'solid-js';
import type { McpReactiveStore } from '../store/mcpReactiveStore.ts';

interface TelemetryHudProps {
  store: McpReactiveStore;
}

export const TelemetryHud: Component<TelemetryHudProps> = (props) => {
  return (
    <section class="hud-grid" aria-label="Engine Telemetry HUD">
      <div class="hud-card">
        <span class="hud-label">WASM Runtime Mode</span>
        <strong class="hud-value accent-cyan">
          {props.store.runtimeMode() === 'rust-wasm' ? 'Rust wasm32' : 'Deterministic Mirror'}
        </strong>
      </div>
      <div class="hud-card">
        <span class="hud-label">MCP Session State</span>
        <strong class="hud-value accent-green">{props.store.sessionState().toUpperCase()}</strong>
      </div>
      <div class="hud-card">
        <span class="hud-label">Avg Dispatch Latency</span>
        <strong class="hud-value">{props.store.avgLatencyUs()} µs</strong>
      </div>
      <div class="hud-card">
        <span class="hud-label">Invariant Pass Rate</span>
        <strong class="hud-value">{props.store.successRatePct()}%</strong>
      </div>
      <div class="hud-card">
        <span class="hud-label">Ring Buffer Frames</span>
        <strong class="hud-value">{props.store.telemetryFrames().length} / 64</strong>
      </div>
    </section>
  );
};
