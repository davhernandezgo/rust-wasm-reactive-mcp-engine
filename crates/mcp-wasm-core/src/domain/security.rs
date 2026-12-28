use std::collections::HashSet;

pub const MAX_PAYLOAD_BYTES: usize = 65_536;
pub const MAX_URI_LENGTH: usize = 256;

/// Capability-based allowlist policy enforcing least privilege for in-browser tools.
#[derive(Debug, Clone)]
pub struct CapabilityPolicy {
    allowed_tools: HashSet<String>,
    max_payload_bytes: usize,
}

impl Default for CapabilityPolicy {
    fn default() -> Self {
        let mut allowed_tools = HashSet::new();
        allowed_tools.insert("ast_expr_eval".to_string());
        allowed_tools.insert("kv_memory_store".to_string());
        allowed_tools.insert("json_schema_validate".to_string());
        allowed_tools.insert("entropy_guard_scan".to_string());
        Self {
            allowed_tools,
            max_payload_bytes: MAX_PAYLOAD_BYTES,
        }
    }
}

impl CapabilityPolicy {
    pub fn with_allowed_tools(tools: impl IntoIterator<Item = String>) -> Self {
        Self {
            allowed_tools: tools.into_iter().collect(),
            max_payload_bytes: MAX_PAYLOAD_BYTES,
        }
    }

    pub fn is_tool_permitted(&self, name: &str) -> bool {
        self.allowed_tools.contains(name)
    }

    pub fn grant_tool(&mut self, name: impl Into<String>) {
        self.allowed_tools.insert(name.into());
    }

    pub fn revoke_tool(&mut self, name: &str) -> bool {
        self.allowed_tools.remove(name)
    }

    pub fn validate_payload_size(&self, raw: &str) -> Result<(), String> {
        if raw.len() > self.max_payload_bytes {
            return Err(format!(
                "Payload byte length {} exceeds sandbox ceiling of {} bytes",
                raw.len(),
                self.max_payload_bytes
            ));
        }
        Ok(())
    }
}

/// Returns true when the string contains zero-width or bidirectional override formatting chars.
pub fn contains_invisible_unicode(input: &str) -> bool {
    input.chars().any(|ch| {
        matches!(
            ch,
            '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{206F}' | '\u{FEFF}'
        )
    })
}

/// Sanitizes MCP resource URIs against path traversal, encoded bypasses, control bytes, and SSRF schemes.
pub fn sanitize_resource_uri(uri: &str) -> Result<String, String> {
    let trimmed = uri.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_URI_LENGTH {
        return Err("Resource URI must be between 1 and 256 characters".to_string());
    }
    if trimmed.chars().any(char::is_control)
        || contains_invisible_unicode(trimmed)
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.contains('@')
    {
        return Err(
            "Path traversal, userinfo spoofing, or illegal control character detected in URI"
                .to_string(),
        );
    }

    let lower = trimmed.to_ascii_lowercase();
    for encoded_bypass in ["%2e", "%2f", "%5c", "%00"] {
        if lower.contains(encoded_bypass) {
            return Err(format!(
                "Encoded traversal or null-byte sequence '{encoded_bypass}' is forbidden in URI"
            ));
        }
    }

    let blocked_prefixes = [
        "file://",
        "javascript:",
        "data:",
        "http://127.0.0.1",
        "http://localhost",
        "http://169.254.",
        "http://10.",
    ];
    for prefix in blocked_prefixes {
        if lower.starts_with(prefix) {
            return Err(format!(
                "Blocked unsafe URI scheme or host prefix: {prefix}"
            ));
        }
    }

    let rest = if let Some(after) = lower.strip_prefix("mcp://") {
        after
    } else if let Some(after) = lower.strip_prefix("memory://") {
        after
    } else {
        return Err("Only 'mcp://' and 'memory://' sandboxed schemes are permitted".to_string());
    };

    if rest.is_empty() || rest.starts_with('/') {
        return Err("Resource URI must include a non-empty authority segment".to_string());
    }

    Ok(trimmed.to_string())
}

/// Deterministic Token Bucket rate limiter driven by caller-provided monotonic millisecond clocks.
/// Designed specifically for single-threaded WASM linear memory without OS sleep/clock dependencies.
#[derive(Debug, Clone)]
pub struct TokenBucketRateLimiter {
    capacity: f64,
    tokens: f64,
    refill_per_ms: f64,
    last_refill_ms: u64,
}

impl TokenBucketRateLimiter {
    pub fn new(capacity: f64, tokens_per_second: f64, start_ms: u64) -> Self {
        let safe_cap = capacity.max(1.0);
        let safe_rate = tokens_per_second.max(0.1);
        Self {
            capacity: safe_cap,
            tokens: safe_cap,
            refill_per_ms: safe_rate / 1000.0,
            last_refill_ms: start_ms,
        }
    }

    pub fn try_acquire(&mut self, now_ms: u64) -> bool {
        if now_ms > self.last_refill_ms {
            let elapsed = (now_ms - self.last_refill_ms) as f64;
            self.tokens = (self.tokens + elapsed * self.refill_per_ms).min(self.capacity);
            self.last_refill_ms = now_ms;
        }
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }

    pub fn available_tokens(&self) -> f64 {
        self.tokens
    }
}
