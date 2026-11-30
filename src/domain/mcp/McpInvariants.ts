import type { McpToolDescriptor } from './McpTypes.ts';

export const MAX_MCP_PAYLOAD_BYTES = 65_536;
export const MAX_URI_LENGTH = 256;

const BLOCKED_URI_PREFIXES = [
  'file://',
  'javascript:',
  'data:',
  'http://127.0.0.1',
  'http://localhost',
  'http://169.254.',
  'http://10.',
] as const;

export class McpDomainError extends Error {
  public readonly code: number;

  public constructor(code: number, message: string) {
    super(message);
    this.name = 'McpDomainError';
    this.code = code;
  }
}

/**
 * Validates payload byte budget before crossing the JS -> WASM ABI boundary.
 */
export function assertPayloadWithinBudget(serializedJson: string): void {
  const byteLength = new TextEncoder().encode(serializedJson).byteLength;
  if (byteLength > MAX_MCP_PAYLOAD_BYTES) {
    throw new McpDomainError(
      -32005,
      `Payload size (${byteLength} bytes) exceeds sandbox ceiling of ${MAX_MCP_PAYLOAD_BYTES} bytes`
    );
  }
}

/**
 * Sanitizes MCP resource URIs against path traversal, null bytes, and SSRF targets.
 */
export function sanitizeMcpResourceUri(rawUri: string): string {
  const trimmed = rawUri.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URI_LENGTH) {
    throw new McpDomainError(-32005, 'Resource URI must be between 1 and 256 characters');
  }
  if (trimmed.includes('\0') || trimmed.includes('..') || trimmed.includes('\\')) {
    throw new McpDomainError(-32005, 'Path traversal or illegal escape detected in resource URI');
  }

  const lower = trimmed.toLowerCase();
  for (const prefix of BLOCKED_URI_PREFIXES) {
    if (lower.startsWith(prefix)) {
      throw new McpDomainError(-32005, `Blocked unsafe URI prefix: ${prefix}`);
    }
  }

  if (!lower.startsWith('mcp://') && !lower.startsWith('memory://')) {
    throw new McpDomainError(-32005, "Only 'mcp://' and 'memory://' sandbox schemes are permitted");
  }

  return trimmed;
}

/**
 * Validates tool invocation arguments against the descriptor's schema before invoking WASM.
 */
export function assertValidToolArguments(
  descriptor: McpToolDescriptor,
  args: Record<string, unknown>
): void {
  const required = descriptor.inputSchema.required ?? [];
  for (const field of required) {
    if (!(field in args) || args[field] === undefined || args[field] === null) {
      throw new McpDomainError(-32602, `Missing required argument '${field}' for tool '${descriptor.name}'`);
    }
  }

  for (const [key, propSchema] of Object.entries(descriptor.inputSchema.properties)) {
    const val = args[key];
    if (val === undefined) continue;

    if (propSchema.type === 'string' && typeof val !== 'string') {
      throw new McpDomainError(-32602, `Argument '${key}' must be a string`);
    }
    if (propSchema.type === 'string' && typeof val === 'string' && propSchema.minLength !== undefined) {
      if (val.length < propSchema.minLength) {
        throw new McpDomainError(
          -32602,
          `Argument '${key}' must have length >= ${propSchema.minLength}`
        );
      }
    }
    if (propSchema.type === 'object' && (typeof val !== 'object' || val === null || Array.isArray(val))) {
      throw new McpDomainError(-32602, `Argument '${key}' must be a plain object`);
    }
  }
}
