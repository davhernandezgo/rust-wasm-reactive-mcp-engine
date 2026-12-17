## Summary

<!-- Concise summary of the Rust/WASM, SolidJS, security, or CI improvement introduced by this PR. -->

## Type of Change

- [ ] Rust `mcp-wasm-core` feature or security hardening
- [ ] TypeScript `DeterministicMcpAdapter` / SolidJS UI parity update
- [ ] Unit or integration test expansion
- [ ] CI/CD or documentation update

## Verification Checklist

- [ ] `cargo fmt --manifest-path crates/mcp-wasm-core/Cargo.toml --check` passes
- [ ] `cargo clippy --manifest-path crates/mcp-wasm-core/Cargo.toml --all-targets -- -D warnings` passes
- [ ] `cargo test --manifest-path crates/mcp-wasm-core/Cargo.toml` passes
- [ ] `cargo check --manifest-path crates/mcp-wasm-core/Cargo.toml --target wasm32-unknown-unknown --features wasm` passes
- [ ] `npm run typecheck && npm test && npm run build` passes
