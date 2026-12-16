use serde_json::{json, Value};

use crate::domain::protocol::{
    ImplementationInfo, InitializeResult, JsonRpcRequest, JsonRpcResponse, McpErrorCode,
    ResourceCapability, ResourceDescriptor, ServerCapabilities, SessionState, ToolCapability,
    JSON_RPC_VERSION, MCP_PROTOCOL_VERSION,
};
use crate::domain::security::{sanitize_resource_uri, CapabilityPolicy, TokenBucketRateLimiter};
use crate::domain::tools::ToolSandbox;
use crate::infrastructure::ring_buffer::{TelemetryFrame, TelemetryRingBuffer};

const MAX_BATCH_REQUESTS: usize = 16;

/// Clean Architecture Application Orchestrator for the In-Browser MCP Engine.
pub struct McpEngine {
    state: SessionState,
    policy: CapabilityPolicy,
    rate_limiter: TokenBucketRateLimiter,
    sandbox: ToolSandbox,
    telemetry: TelemetryRingBuffer,
}

impl Default for McpEngine {
    fn default() -> Self {
        Self::new(CapabilityPolicy::default(), 25.0, 25.0, 0)
    }
}

impl McpEngine {
    pub fn new(policy: CapabilityPolicy, burst_capacity: f64, rps: f64, start_ms: u64) -> Self {
        Self {
            state: SessionState::Disconnected,
            policy,
            rate_limiter: TokenBucketRateLimiter::new(burst_capacity, rps, start_ms),
            sandbox: ToolSandbox::new(),
            telemetry: TelemetryRingBuffer::default(),
        }
    }

    pub fn state(&self) -> SessionState {
        self.state
    }

    pub fn policy_mut(&mut self) -> &mut CapabilityPolicy {
        &mut self.policy
    }

    pub fn drain_telemetry(&mut self) -> Vec<TelemetryFrame> {
        self.telemetry.drain_all()
    }

    pub fn dispatch_str(&mut self, raw_json: &str, now_ms: u64) -> String {
        if let Err(msg) = self.policy.validate_payload_size(raw_json) {
            self.telemetry
                .push(now_ms, "payload_guard", 12, false, raw_json.len());
            let err_resp = JsonRpcResponse::err(None, McpErrorCode::SecurityViolation, msg, None);
            return serde_json::to_string(&err_resp).unwrap_or_default();
        }

        let trimmed = raw_json.trim_start();
        if trimmed.starts_with('[') {
            return self.dispatch_batch_str(raw_json, now_ms);
        }

        let response = self.dispatch_internal(raw_json, now_ms);
        serde_json::to_string(&response).unwrap_or_else(|err| {
            format!(
                r#"{{"jsonrpc":"2.0","id":null,"error":{{"code":-32603,"message":"Serialization failure: {err}"}}}}"#
            )
        })
    }

    fn dispatch_batch_str(&mut self, raw_json: &str, now_ms: u64) -> String {
        let items: Vec<Value> = match serde_json::from_str(raw_json) {
            Ok(parsed) => parsed,
            Err(err) => {
                self.telemetry
                    .push(now_ms, "parse_error", 15, false, raw_json.len());
                let resp = JsonRpcResponse::err(
                    None,
                    McpErrorCode::ParseError,
                    format!("Invalid JSON-RPC batch payload: {err}"),
                    None,
                );
                return serde_json::to_string(&resp).unwrap_or_default();
            }
        };

        if items.is_empty() {
            self.telemetry
                .push(now_ms, "invalid_request", 10, false, raw_json.len());
            let resp = JsonRpcResponse::err(
                None,
                McpErrorCode::InvalidRequest,
                "JSON-RPC batch request cannot be empty",
                None,
            );
            return serde_json::to_string(&resp).unwrap_or_default();
        }

        if items.len() > MAX_BATCH_REQUESTS {
            self.telemetry
                .push(now_ms, "batch_guard", 12, false, raw_json.len());
            let resp = JsonRpcResponse::err(
                None,
                McpErrorCode::SecurityViolation,
                format!(
                    "Batch size {} exceeds sandbox ceiling of {} requests",
                    items.len(),
                    MAX_BATCH_REQUESTS
                ),
                None,
            );
            return serde_json::to_string(&resp).unwrap_or_default();
        }

        let responses: Vec<JsonRpcResponse> = items
            .into_iter()
            .map(|val| self.dispatch_value(val, now_ms))
            .collect();

        serde_json::to_string(&responses).unwrap_or_else(|err| {
            format!(
                r#"{{"jsonrpc":"2.0","id":null,"error":{{"code":-32603,"message":"Batch serialization failure: {err}"}}}}"#
            )
        })
    }

    fn dispatch_value(&mut self, value: Value, now_ms: u64) -> JsonRpcResponse {
        let raw_len = value.to_string().len();
        let req: JsonRpcRequest = match serde_json::from_value(value) {
            Ok(parsed) => parsed,
            Err(err) => {
                self.telemetry
                    .push(now_ms, "invalid_request", 12, false, raw_len);
                return JsonRpcResponse::err(
                    None,
                    McpErrorCode::InvalidRequest,
                    format!("Invalid JSON-RPC request in batch: {err}"),
                    None,
                );
            }
        };

        self.execute_parsed_request(req, raw_len, now_ms)
    }

    fn dispatch_internal(&mut self, raw_json: &str, now_ms: u64) -> JsonRpcResponse {
        let req: JsonRpcRequest = match serde_json::from_str(raw_json) {
            Ok(parsed) => parsed,
            Err(err) => {
                self.telemetry
                    .push(now_ms, "parse_error", 15, false, raw_json.len());
                return JsonRpcResponse::err(
                    None,
                    McpErrorCode::ParseError,
                    format!("Invalid JSON-RPC payload: {err}"),
                    None,
                );
            }
        };

        self.execute_parsed_request(req, raw_json.len(), now_ms)
    }

    fn execute_parsed_request(
        &mut self,
        req: JsonRpcRequest,
        payload_len: usize,
        now_ms: u64,
    ) -> JsonRpcResponse {
        if req.jsonrpc != JSON_RPC_VERSION || req.method.trim().is_empty() {
            self.telemetry
                .push(now_ms, "invalid_request", 10, false, payload_len);
            return JsonRpcResponse::err(
                req.id,
                McpErrorCode::InvalidRequest,
                "Expected jsonrpc='2.0' and non-empty method",
                None,
            );
        }

        if !self.rate_limiter.try_acquire(now_ms) {
            self.telemetry
                .push(now_ms, &req.method, 18, false, payload_len);
            return JsonRpcResponse::err(
                req.id,
                McpErrorCode::RateLimitExceeded,
                "Rate limit exceeded inside WASM MCP sandbox",
                Some(json!({ "availableTokens": self.rate_limiter.available_tokens() })),
            );
        }

        let resp = self.route_method(&req, now_ms);
        let ok = resp.error.is_none();
        self.telemetry
            .push(now_ms, &req.method, 42, ok, payload_len);
        resp
    }

    fn route_method(&mut self, req: &JsonRpcRequest, _now_ms: u64) -> JsonRpcResponse {
        match req.method.as_str() {
            "initialize" => {
                self.state = SessionState::Ready;
                let init = InitializeResult {
                    protocol_version: MCP_PROTOCOL_VERSION.to_string(),
                    capabilities: ServerCapabilities {
                        tools: ToolCapability { list_changed: true },
                        resources: ResourceCapability {
                            subscribe: true,
                            list_changed: true,
                        },
                    },
                    server_info: ImplementationInfo {
                        name: "rust-wasm-reactive-mcp-engine".to_string(),
                        version: "1.0.0".to_string(),
                    },
                };
                JsonRpcResponse::ok(req.id.clone(), json!(init))
            }
            "notifications/initialized" => {
                if self.state == SessionState::Disconnected {
                    self.state = SessionState::Ready;
                }
                JsonRpcResponse::ok(req.id.clone(), json!({ "acknowledged": true }))
            }
            "ping" => JsonRpcResponse::ok(req.id.clone(), json!({ "pong": true })),
            "tools/list" => {
                if !self.state.can_execute_operational_methods() {
                    return JsonRpcResponse::err(
                        req.id.clone(),
                        McpErrorCode::ServerNotInitialized,
                        "Session must complete 'initialize' before calling tools/list",
                        None,
                    );
                }
                let tools: Vec<_> = self
                    .sandbox
                    .descriptors()
                    .into_iter()
                    .filter(|t| self.policy.is_tool_permitted(&t.name))
                    .collect();
                JsonRpcResponse::ok(req.id.clone(), json!({ "tools": tools }))
            }
            "tools/call" => {
                if !self.state.can_execute_operational_methods() {
                    return JsonRpcResponse::err(
                        req.id.clone(),
                        McpErrorCode::ServerNotInitialized,
                        "Session must complete 'initialize' before calling tools/call",
                        None,
                    );
                }
                let params = match req.params.as_ref().and_then(Value::as_object) {
                    Some(obj) => obj,
                    None => {
                        return JsonRpcResponse::err(
                            req.id.clone(),
                            McpErrorCode::InvalidParams,
                            "tools/call requires an object params payload",
                            None,
                        );
                    }
                };
                let tool_name = match params.get("name").and_then(Value::as_str) {
                    Some(name) => name,
                    None => {
                        return JsonRpcResponse::err(
                            req.id.clone(),
                            McpErrorCode::InvalidParams,
                            "tools/call requires string 'name'",
                            None,
                        );
                    }
                };
                if !self.policy.is_tool_permitted(tool_name) {
                    return JsonRpcResponse::err(
                        req.id.clone(),
                        McpErrorCode::CapabilityDenied,
                        format!("Capability denied for tool '{tool_name}'"),
                        None,
                    );
                }
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                match self.sandbox.execute(tool_name, &arguments) {
                    Ok(res) => JsonRpcResponse::ok(req.id.clone(), json!(res)),
                    Err(err_msg) => JsonRpcResponse::err(
                        req.id.clone(),
                        McpErrorCode::InvalidParams,
                        err_msg,
                        None,
                    ),
                }
            }
            "resources/list" => {
                if !self.state.can_execute_operational_methods() {
                    return JsonRpcResponse::err(
                        req.id.clone(),
                        McpErrorCode::ServerNotInitialized,
                        "Session must complete 'initialize' before calling resources/list",
                        None,
                    );
                }
                let resources = vec![
                    ResourceDescriptor {
                        uri: "mcp://workspace/kv-snapshot".to_string(),
                        name: "WASM KV Snapshot".to_string(),
                        mime_type: "application/json".to_string(),
                        description: "Live snapshot of sandboxed WASM linear memory KV store."
                            .to_string(),
                    },
                    ResourceDescriptor {
                        uri: "memory://telemetry/capabilities".to_string(),
                        name: "Active Capability Policy".to_string(),
                        mime_type: "application/json".to_string(),
                        description:
                            "Current runtime security constraints and MCP protocol version."
                                .to_string(),
                    },
                ];
                JsonRpcResponse::ok(req.id.clone(), json!({ "resources": resources }))
            }
            "resources/read" => {
                if !self.state.can_execute_operational_methods() {
                    return JsonRpcResponse::err(
                        req.id.clone(),
                        McpErrorCode::ServerNotInitialized,
                        "Session must complete 'initialize' before calling resources/read",
                        None,
                    );
                }
                let uri = match req
                    .params
                    .as_ref()
                    .and_then(|p| p.get("uri"))
                    .and_then(Value::as_str)
                {
                    Some(u) => u,
                    None => {
                        return JsonRpcResponse::err(
                            req.id.clone(),
                            McpErrorCode::InvalidParams,
                            "resources/read requires string 'uri'",
                            None,
                        );
                    }
                };
                let safe_uri = match sanitize_resource_uri(uri) {
                    Ok(s) => s,
                    Err(reason) => {
                        return JsonRpcResponse::err(
                            req.id.clone(),
                            McpErrorCode::SecurityViolation,
                            reason,
                            None,
                        );
                    }
                };
                match safe_uri.as_str() {
                    "mcp://workspace/kv-snapshot" => JsonRpcResponse::ok(
                        req.id.clone(),
                        json!({
                            "contents": [{
                                "uri": safe_uri,
                                "mimeType": "application/json",
                                "text": self.sandbox.read_kv_snapshot().to_string()
                            }]
                        }),
                    ),
                    "memory://telemetry/capabilities" => JsonRpcResponse::ok(
                        req.id.clone(),
                        json!({
                            "contents": [{
                                "uri": safe_uri,
                                "mimeType": "application/json",
                                "text": json!({
                                    "protocolVersion": MCP_PROTOCOL_VERSION,
                                    "sandbox": "wasm32-forbid-unsafe"
                                }).to_string()
                            }]
                        }),
                    ),
                    _ => JsonRpcResponse::err(
                        req.id.clone(),
                        McpErrorCode::InvalidParams,
                        format!("Resource '{safe_uri}' not found"),
                        None,
                    ),
                }
            }
            _ => JsonRpcResponse::err(
                req.id.clone(),
                McpErrorCode::MethodNotFound,
                format!("Unsupported MCP method '{}'", req.method),
                None,
            ),
        }
    }
}
