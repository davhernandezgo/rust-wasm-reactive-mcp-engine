import { describe, expect, it } from 'vitest';
import {
  assertPayloadWithinBudget,
  assertValidToolArguments,
  MAX_MCP_PAYLOAD_BYTES,
  McpDomainError,
  sanitizeMcpResourceUri,
} from '../../src/domain/mcp/McpInvariants.ts';
import type { McpToolDescriptor } from '../../src/domain/mcp/McpTypes.ts';

describe('McpInvariants', () => {
  it('accepts valid sandboxed mcp:// and memory:// URIs', () => {
    expect(sanitizeMcpResourceUri('mcp://workspace/kv-snapshot')).toBe(
      'mcp://workspace/kv-snapshot'
    );
    expect(sanitizeMcpResourceUri('  memory://telemetry/capabilities  ')).toBe(
      'memory://telemetry/capabilities'
    );
  });

  it('rejects path traversal, encoded bypasses, missing authority, file://, and SSRF URIs', () => {
    expect(() => sanitizeMcpResourceUri('mcp://workspace/../../etc/passwd')).toThrow(
      McpDomainError
    );
    expect(() => sanitizeMcpResourceUri('mcp://workspace/%2e%2e/etc/passwd')).toThrow(
      McpDomainError
    );
    expect(() => sanitizeMcpResourceUri('mcp:///missing-authority')).toThrow(McpDomainError);
    expect(() => sanitizeMcpResourceUri('mcp://workspace/bad\nuri')).toThrow(McpDomainError);
    expect(() => sanitizeMcpResourceUri('file:///etc/shadow')).toThrow(McpDomainError);
    expect(() => sanitizeMcpResourceUri('http://169.254.169.254/latest/meta-data')).toThrow(
      McpDomainError
    );
    expect(() => sanitizeMcpResourceUri('javascript:alert(1)')).toThrow(McpDomainError);
    expect(() => sanitizeMcpResourceUri('mcp://trusted@evil.local/kv-snapshot')).toThrow(
      McpDomainError
    );
    expect(() => sanitizeMcpResourceUri('mcp://workspace/kv\u200Bsnapshot')).toThrow(McpDomainError);
  });

  it('rejects payloads exceeding 64 KiB sandbox ceiling', () => {
    const oversized = 'x'.repeat(MAX_MCP_PAYLOAD_BYTES + 1);
    expect(() => assertPayloadWithinBudget(oversized)).toThrow(McpDomainError);
  });

  it('enforces tool descriptor required fields and minLength constraints', () => {
    const descriptor: McpToolDescriptor = {
      name: 'ast_expr_eval',
      description: 'Safe math evaluator',
      inputSchema: {
        type: 'object',
        required: ['expression'],
        properties: {
          expression: { type: 'string', minLength: 1 },
        },
      },
    };

    expect(() => assertValidToolArguments(descriptor, { expression: '2 + 2' })).not.toThrow();
    expect(() => assertValidToolArguments(descriptor, {})).toThrow(McpDomainError);
    expect(() => assertValidToolArguments(descriptor, { expression: '' })).toThrow(McpDomainError);
    expect(() => assertValidToolArguments(descriptor, { expression: 42 })).toThrow(McpDomainError);
  });
});
