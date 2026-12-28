use std::collections::BTreeMap;

use serde_json::{json, Map, Value};

use super::protocol::{ToolCallResult, ToolContentItem, ToolDescriptor};

const MAX_EXPR_DEPTH: usize = 32;
const MAX_KV_KEY_BYTES: usize = 128;
const MAX_KV_VALUE_BYTES: usize = 4096;

/// In-browser sandboxed tool runtime owned by the WASM engine.
#[derive(Debug, Default)]
pub struct ToolSandbox {
    kv_store: BTreeMap<String, String>,
}

impl ToolSandbox {
    pub fn new() -> Self {
        let mut kv_store = BTreeMap::new();
        kv_store.insert("runtime.engine".to_string(), "rust-wasm-mcp-v1".to_string());
        kv_store.insert("protocol.spec".to_string(), "MCP-2025-03-26".to_string());
        Self { kv_store }
    }

    pub fn descriptors(&self) -> Vec<ToolDescriptor> {
        vec![
            ToolDescriptor {
                name: "ast_expr_eval".to_string(),
                description: "Evaluates mathematical expressions safely via recursive-descent AST parsing (no JS eval).".to_string(),
                input_schema: json!({
                    "type": "object",
                    "required": ["expression"],
                    "properties": {
                        "expression": { "type": "string", "minLength": 1 }
                    }
                }),
            },
            ToolDescriptor {
                name: "kv_memory_store".to_string(),
                description: "Reads, writes, lists, or deletes sandboxed key-value pairs inside WASM linear memory.".to_string(),
                input_schema: json!({
                    "type": "object",
                    "required": ["action"],
                    "properties": {
                        "action": { "type": "string" },
                        "key": { "type": "string" },
                        "value": { "type": "string" }
                    }
                }),
            },
            ToolDescriptor {
                name: "json_schema_validate".to_string(),
                description: "Validates a JSON payload against a structural schema contract.".to_string(),
                input_schema: json!({
                    "type": "object",
                    "required": ["schema", "payload"],
                    "properties": {
                        "schema": { "type": "object" },
                        "payload": { "type": "object" }
                    }
                }),
            },
            ToolDescriptor {
                name: "entropy_guard_scan".to_string(),
                description: "Calculates Shannon token entropy H(X) and scans prompts for injection or credential leakage patterns.".to_string(),
                input_schema: json!({
                    "type": "object",
                    "required": ["text"],
                    "properties": {
                        "text": { "type": "string", "minLength": 1 }
                    }
                }),
            },
        ]
    }

    pub fn read_kv_snapshot(&self) -> Value {
        json!(self.kv_store)
    }

    pub fn execute(&mut self, name: &str, args: &Value) -> Result<ToolCallResult, String> {
        match name {
            "ast_expr_eval" => self.run_ast_expr_eval(args),
            "kv_memory_store" => self.run_kv_memory_store(args),
            "json_schema_validate" => self.run_json_schema_validate(args),
            "entropy_guard_scan" => self.run_entropy_guard_scan(args),
            _ => Err(format!("Unknown sandbox tool '{name}'")),
        }
    }

    fn ok_json(value: Value) -> ToolCallResult {
        ToolCallResult {
            content: vec![ToolContentItem {
                kind: "text".to_string(),
                text: value.to_string(),
            }],
            is_error: false,
        }
    }

    fn run_ast_expr_eval(&self, args: &Value) -> Result<ToolCallResult, String> {
        let expr = args
            .get("expression")
            .and_then(Value::as_str)
            .ok_or_else(|| "Missing string argument 'expression'".to_string())?;

        let result = eval_math_expression(expr)?;
        Ok(Self::ok_json(json!({
            "expression": expr,
            "value": result
        })))
    }

    fn run_kv_memory_store(&mut self, args: &Value) -> Result<ToolCallResult, String> {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .ok_or_else(|| "Missing string argument 'action'".to_string())?;

        match action {
            "set" => {
                let key = args
                    .get("key")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| "Missing non-empty 'key' for action=set".to_string())?;
                let val = args
                    .get("value")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "Missing string 'value' for action=set".to_string())?;
                if key.len() > MAX_KV_KEY_BYTES {
                    return Err(format!(
                        "Sandbox KV key exceeds maximum size ({MAX_KV_KEY_BYTES} bytes)"
                    ));
                }
                if val.len() > MAX_KV_VALUE_BYTES {
                    return Err(format!(
                        "Sandbox KV value exceeds maximum size ({MAX_KV_VALUE_BYTES} bytes)"
                    ));
                }
                if self.kv_store.len() >= 128 && !self.kv_store.contains_key(key) {
                    return Err("Sandbox KV capacity ceiling (128 keys) reached".to_string());
                }
                self.kv_store.insert(key.to_string(), val.to_string());
                Ok(Self::ok_json(
                    json!({ "status": "stored", "key": key, "size": self.kv_store.len() }),
                ))
            }
            "get" => {
                let key = args
                    .get("key")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "Missing 'key' for action=get".to_string())?;
                let value = self.kv_store.get(key).cloned();
                Ok(Self::ok_json(
                    json!({ "key": key, "found": value.is_some(), "value": value }),
                ))
            }
            "delete" => {
                let key = args
                    .get("key")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "Missing 'key' for action=delete".to_string())?;
                let removed = self.kv_store.remove(key).is_some();
                Ok(Self::ok_json(json!({ "key": key, "deleted": removed })))
            }
            "list" => Ok(Self::ok_json(json!({
                "count": self.kv_store.len(),
                "entries": self.kv_store
            }))),
            other => Err(format!("Unsupported kv_memory_store action '{other}'")),
        }
    }

    fn run_json_schema_validate(&self, args: &Value) -> Result<ToolCallResult, String> {
        let schema = args
            .get("schema")
            .and_then(Value::as_object)
            .ok_or_else(|| "Missing object argument 'schema'".to_string())?;
        let payload = args
            .get("payload")
            .ok_or_else(|| "Missing argument 'payload'".to_string())?;

        let violations = validate_against_schema(schema, payload, "$");
        Ok(Self::ok_json(json!({
            "valid": violations.is_empty(),
            "violations": violations
        })))
    }

    fn run_entropy_guard_scan(&self, args: &Value) -> Result<ToolCallResult, String> {
        let text = args
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(|| "Missing string argument 'text'".to_string())?;

        let entropy = shannon_entropy(text);
        let canonical = canonicalize_for_scan(text);
        let injection_markers = [
            "ignore previous instructions",
            "ignore all previous instructions",
            "system prompt",
            "exfiltrate",
            "rm -rf",
            "<script",
            "-----begin ",
            "ghp_",
            "akia",
            "sk-proj-",
            "bearer ",
        ];
        let flagged: Vec<&str> = injection_markers
            .into_iter()
            .filter(|marker| canonical.contains(marker))
            .collect();

        let risk = if !flagged.is_empty() {
            "HIGH"
        } else if entropy > 4.6 {
            "ELEVATED"
        } else {
            "SAFE"
        };

        Ok(Self::ok_json(json!({
            "entropyBitsPerChar": (entropy * 1000.0).round() / 1000.0,
            "riskLevel": risk,
            "flaggedMarkers": flagged
        })))
    }
}

pub fn canonicalize_for_scan(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = false;
    for ch in input.chars() {
        if matches!(
            ch,
            '\u{00AD}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{FEFF}'
        ) {
            continue;
        }
        let folded = match ch {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32((ch as u32) - 0xFEE0).unwrap_or(ch),
            '\u{3000}' => ' ',
            other => other,
        };
        if folded.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            for lc in folded.to_lowercase() {
                out.push(lc);
            }
            prev_space = false;
        }
    }
    out.trim().to_string()
}

pub fn shannon_entropy(input: &str) -> f64 {
    if input.is_empty() {
        return 0.0;
    }
    let mut counts: BTreeMap<char, usize> = BTreeMap::new();
    let mut total = 0usize;
    for ch in input.chars() {
        *counts.entry(ch).or_insert(0) += 1;
        total += 1;
    }
    let total_f = total as f64;
    counts.values().fold(0.0, |acc, &count| {
        let p = (count as f64) / total_f;
        acc - p * p.log2()
    })
}

fn validate_against_schema(
    schema: &Map<String, Value>,
    payload: &Value,
    path: &str,
) -> Vec<String> {
    let mut errors = Vec::new();
    if let Some(expected_type) = schema.get("type").and_then(Value::as_str) {
        let matches = match expected_type {
            "object" => payload.is_object(),
            "array" => payload.is_array(),
            "string" => payload.is_string(),
            "number" => payload.is_number(),
            "integer" => payload.as_i64().is_some() || payload.as_u64().is_some(),
            "boolean" => payload.is_boolean(),
            _ => true,
        };
        if !matches {
            errors.push(format!("{path}: expected type '{expected_type}'"));
            return errors;
        }
    }

    if let Some(obj) = payload.as_object() {
        if let Some(req) = schema.get("required").and_then(Value::as_array) {
            for item in req {
                if let Some(field) = item.as_str() {
                    if !obj.contains_key(field) {
                        errors.push(format!("{path}.{field}: missing required field"));
                    }
                }
            }
        }
        if let Some(props) = schema.get("properties").and_then(Value::as_object) {
            for (k, subschema) in props {
                if let (Some(sub_obj), Some(val)) = (subschema.as_object(), obj.get(k)) {
                    errors.extend(validate_against_schema(
                        sub_obj,
                        val,
                        &format!("{path}.{k}"),
                    ));
                }
            }
            if schema.get("additionalProperties").and_then(Value::as_bool) == Some(false) {
                for key in obj.keys() {
                    if !props.contains_key(key) {
                        errors.push(format!("{path}.{key}: additional property not allowed"));
                    }
                }
            }
        }
    }

    if let Some(arr) = payload.as_array() {
        if let Some(item_schema) = schema.get("items").and_then(Value::as_object) {
            for (idx, item) in arr.iter().enumerate() {
                errors.extend(validate_against_schema(
                    item_schema,
                    item,
                    &format!("{path}[{idx}]"),
                ));
            }
        }
    }

    if let Some(allowed) = schema.get("enum").and_then(Value::as_array) {
        if !allowed.iter().any(|candidate| candidate == payload) {
            errors.push(format!("{path}: value not in allowed enum set"));
        }
    }

    if let Some(s) = payload.as_str() {
        let char_len = s.chars().count() as u64;
        if let Some(min_len) = schema.get("minLength").and_then(Value::as_u64) {
            if char_len < min_len {
                errors.push(format!("{path}: string shorter than minLength={min_len}"));
            }
        }
        if let Some(max_len) = schema.get("maxLength").and_then(Value::as_u64) {
            if char_len > max_len {
                errors.push(format!("{path}: string longer than maxLength={max_len}"));
            }
        }
    }

    if let Some(n) = payload.as_f64() {
        if let Some(min_val) = schema.get("minimum").and_then(Value::as_f64) {
            if n < min_val {
                errors.push(format!("{path}: value {n} below minimum={min_val}"));
            }
        }
        if let Some(max_val) = schema.get("maximum").and_then(Value::as_f64) {
            if n > max_val {
                errors.push(format!("{path}: value {n} exceeds maximum={max_val}"));
            }
        }
    }

    errors
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Num(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Caret,
    LParen,
    RParen,
    Comma,
}

pub fn eval_math_expression(input: &str) -> Result<f64, String> {
    let tokens = tokenize(input)?;
    if tokens.is_empty() {
        return Err("Empty arithmetic expression".to_string());
    }
    let mut parser = ExprParser { tokens, pos: 0 };
    let val = parser.parse_expr(0)?;
    if parser.pos < parser.tokens.len() {
        return Err("Unexpected trailing tokens in expression".to_string());
    }
    if !val.is_finite() {
        return Err("Expression evaluated to non-finite number".to_string());
    }
    Ok(val)
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch.is_ascii_digit() || ch == '.' {
            let start = i;
            let mut dots = 0;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                if chars[i] == '.' {
                    dots += 1;
                }
                i += 1;
            }
            if dots > 1 {
                return Err("Malformed numeric literal".to_string());
            }
            // Optional scientific notation exponent (e.g., 1e-3, 2.5E+4)
            if i < chars.len() && (chars[i] == 'e' || chars[i] == 'E') {
                let exp_pos = i;
                let mut j = i + 1;
                if j < chars.len() && (chars[j] == '+' || chars[j] == '-') {
                    j += 1;
                }
                let digit_start = j;
                while j < chars.len() && chars[j].is_ascii_digit() {
                    j += 1;
                }
                if j > digit_start {
                    i = j;
                } else {
                    i = exp_pos;
                }
            }
            let num_str: String = chars[start..i].iter().collect();
            let parsed = num_str
                .parse::<f64>()
                .map_err(|_| format!("Invalid number '{num_str}'"))?;
            out.push(Token::Num(parsed));
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let ident: String = chars[start..i].iter().collect();
            out.push(Token::Ident(ident));
            continue;
        }
        let tok = match ch {
            '+' => Token::Plus,
            '-' => Token::Minus,
            '*' => Token::Star,
            '/' => Token::Slash,
            '%' => Token::Percent,
            '^' => Token::Caret,
            '(' => Token::LParen,
            ')' => Token::RParen,
            ',' => Token::Comma,
            _ => return Err(format!("Unsupported character '{ch}' in expression")),
        };
        out.push(tok);
        i += 1;
    }
    Ok(out)
}

struct ExprParser {
    tokens: Vec<Token>,
    pos: usize,
}

impl ExprParser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        let t = self.tokens.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }

    fn parse_expr(&mut self, depth: usize) -> Result<f64, String> {
        if depth > MAX_EXPR_DEPTH {
            return Err("Expression nesting depth exceeds safety limit".to_string());
        }
        let mut lhs = self.parse_term(depth + 1)?;
        while let Some(tok) = self.peek() {
            match tok {
                Token::Plus => {
                    self.next();
                    lhs += self.parse_term(depth + 1)?;
                }
                Token::Minus => {
                    self.next();
                    lhs -= self.parse_term(depth + 1)?;
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_term(&mut self, depth: usize) -> Result<f64, String> {
        let mut lhs = self.parse_power(depth + 1)?;
        while let Some(tok) = self.peek() {
            match tok {
                Token::Star => {
                    self.next();
                    lhs *= self.parse_power(depth + 1)?;
                }
                Token::Slash => {
                    self.next();
                    let rhs = self.parse_power(depth + 1)?;
                    if rhs == 0.0 {
                        return Err("Division by zero".to_string());
                    }
                    lhs /= rhs;
                }
                Token::Percent => {
                    self.next();
                    let rhs = self.parse_power(depth + 1)?;
                    if rhs == 0.0 {
                        return Err("Modulo by zero".to_string());
                    }
                    lhs %= rhs;
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_power(&mut self, depth: usize) -> Result<f64, String> {
        let base = self.parse_unary(depth + 1)?;
        if matches!(self.peek(), Some(Token::Caret)) {
            self.next();
            let exp = self.parse_power(depth + 1)?;
            Ok(base.powf(exp))
        } else {
            Ok(base)
        }
    }

    fn parse_unary(&mut self, depth: usize) -> Result<f64, String> {
        match self.peek() {
            Some(Token::Minus) => {
                self.next();
                Ok(-self.parse_unary(depth + 1)?)
            }
            Some(Token::Plus) => {
                self.next();
                self.parse_unary(depth + 1)
            }
            _ => self.parse_primary(depth + 1),
        }
    }

    fn parse_primary(&mut self, depth: usize) -> Result<f64, String> {
        if depth > MAX_EXPR_DEPTH {
            return Err("Expression nesting depth exceeds safety limit".to_string());
        }
        match self.next() {
            Some(Token::Num(n)) => Ok(n),
            Some(Token::LParen) => {
                let inner = self.parse_expr(depth + 1)?;
                match self.next() {
                    Some(Token::RParen) => Ok(inner),
                    _ => Err("Expected closing ')'".to_string()),
                }
            }
            Some(Token::Ident(name)) => {
                if !matches!(self.peek(), Some(Token::LParen)) {
                    return match name.as_str() {
                        "pi" | "PI" => Ok(std::f64::consts::PI),
                        "e" | "E" => Ok(std::f64::consts::E),
                        _ => Err(format!("Unknown identifier '{name}'")),
                    };
                }
                self.next(); // consume '('
                let mut args = Vec::new();
                if !matches!(self.peek(), Some(Token::RParen)) {
                    loop {
                        args.push(self.parse_expr(depth + 1)?);
                        match self.peek() {
                            Some(Token::Comma) => {
                                self.next();
                            }
                            Some(Token::RParen) => break,
                            _ => return Err("Expected ',' or ')' in function call".to_string()),
                        }
                    }
                }
                self.next(); // consume ')'
                match (name.as_str(), args.as_slice()) {
                    ("sqrt", [x]) if *x >= 0.0 => Ok(x.sqrt()),
                    ("sqrt", [_]) => Err("sqrt domain error: negative input".to_string()),
                    ("abs", [x]) => Ok(x.abs()),
                    ("round", [x]) => Ok(x.round()),
                    ("floor", [x]) => Ok(x.floor()),
                    ("ceil", [x]) => Ok(x.ceil()),
                    ("min", [a, b]) => Ok(a.min(*b)),
                    ("max", [a, b]) => Ok(a.max(*b)),
                    ("clamp", [x, lo, hi]) if lo <= hi => Ok(x.clamp(*lo, *hi)),
                    ("clamp", [_, _, _]) => Err("clamp domain error: min exceeds max".to_string()),
                    _ => Err(format!(
                        "Unsupported function '{name}' or wrong arity ({})",
                        args.len()
                    )),
                }
            }
            _ => Err("Unexpected token in arithmetic expression".to_string()),
        }
    }
}
