import type { AgentRunResult, AgentTraceStep } from '../../domain/agent/AgentTypes.ts';
import type { McpToolDescriptor, WireLogEntry } from '../../domain/mcp/McpTypes.ts';
import { ExecuteMcpToolUseCase } from './ExecuteMcpToolUseCase.ts';

export interface AutonomousAgentRunOutput {
  readonly result: AgentRunResult;
  readonly wireLogs: readonly WireLogEntry[];
}

/**
 * Use Case: Runs an autonomous in-browser ReAct agent loop:
 * 1. Security Guardrail Scan (`entropy_guard_scan`)
 * 2. Intent Planning & Tool Routing (`ast_expr_eval`, `json_schema_validate`, `kv_memory_store`)
 * 3. Audit Persistence (`kv_memory_store` action=set)
 * 4. Structured Final Synthesis
 */
export class RunAutonomousAgentUseCase {
  private readonly executeTool: ExecuteMcpToolUseCase;

  public constructor(executeTool: ExecuteMcpToolUseCase) {
    this.executeTool = executeTool;
  }

  public run(
    goal: string,
    descriptors: readonly McpToolDescriptor[],
    startRequestId: number = 100,
    nowMs: number = Date.now()
  ): AutonomousAgentRunOutput {
    const trimmedGoal = goal.trim();
    const steps: AgentTraceStep[] = [];
    const wireLogs: WireLogEntry[] = [];
    let reqId = startRequestId;
    let totalDurationUs = 0;

    const findDescriptor = (name: string): McpToolDescriptor | undefined =>
      descriptors.find((d) => d.name === name);

    // Step 1: Threat & Entropy Guard Scan
    const entropyDesc = findDescriptor('entropy_guard_scan');
    const scanOut = this.executeTool.execute({
      requestId: reqId++,
      toolName: 'entropy_guard_scan',
      args: { text: trimmedGoal },
      ...(entropyDesc !== undefined ? { descriptor: entropyDesc } : {}),
      nowMs,
    });
    wireLogs.push(scanOut.outboundLog, scanOut.inboundLog);
    totalDurationUs += scanOut.inboundLog.durationUs;

    const scanText = scanOut.response.result?.content[0]?.text ?? '{}';
    const scanParsed = JSON.parse(scanText) as {
      entropyBitsPerChar?: number;
      riskLevel?: string;
      flaggedMarkers?: string[];
    };

    steps.push({
      stepIndex: 1,
      phase: 'thought',
      title: 'Aegis Prompt & Entropy Guard',
      detail: `Shannon entropy=${scanParsed.entropyBitsPerChar ?? 0} bits/char · Risk=${scanParsed.riskLevel ?? 'UNKNOWN'}`,
      toolName: 'entropy_guard_scan',
      toolArgs: { text: trimmedGoal },
      durationUs: scanOut.inboundLog.durationUs,
      timestampMs: nowMs,
    });

    if (scanParsed.riskLevel === 'HIGH') {
      steps.push({
        stepIndex: 2,
        phase: 'blocked',
        title: 'Execution Halted by Invariant Sentinel',
        detail: `Flagged prompt-injection pattern(s): ${(scanParsed.flaggedMarkers ?? []).join(', ')}`,
        durationUs: 5,
        timestampMs: nowMs + 1,
      });
      return {
        result: {
          goal: trimmedGoal,
          completed: false,
          summary: 'Goal rejected by in-WASM Entropy & Prompt Injection Sentinel.',
          steps,
          totalDurationUs,
        },
        wireLogs,
      };
    }

    // Step 2: Detect arithmetic expression or schema validation intent
    const candidateExpr = extractMathExpression(trimmedGoal);
    let primaryObservation = 'No arithmetic sub-expression detected; inspecting KV workspace.';

    if (candidateExpr !== null) {
      try {
        const astDesc = findDescriptor('ast_expr_eval');
        const evalOut = this.executeTool.execute({
          requestId: reqId++,
          toolName: 'ast_expr_eval',
          args: { expression: candidateExpr },
          ...(astDesc !== undefined ? { descriptor: astDesc } : {}),
          nowMs: nowMs + 2,
        });
        wireLogs.push(evalOut.outboundLog, evalOut.inboundLog);
        totalDurationUs += evalOut.inboundLog.durationUs;

        const evalJson = evalOut.response.result?.content[0]?.text ?? '{}';
        if (evalOut.response.error === undefined) {
          primaryObservation = `AST evaluator result: ${evalJson}`;
          steps.push({
            stepIndex: 2,
            phase: 'action',
            title: 'Invoke Sandboxed AST Math Tool',
            detail: `Evaluated '${candidateExpr}' -> ${evalJson}`,
            toolName: 'ast_expr_eval',
            toolArgs: { expression: candidateExpr },
            durationUs: evalOut.inboundLog.durationUs,
            timestampMs: nowMs + 2,
          });
        }
      } catch {
        // Non-math natural language goal continues gracefully to KV memory checkpoint
      }
    }

    // Step 3: Validate audit record schema before persisting to WASM linear memory
    const auditRecord = {
      goal: trimmedGoal.slice(0, 120),
      status: 'verified',
      score: 100,
    };
    const schemaOut = this.executeTool.execute({
      requestId: reqId++,
      toolName: 'json_schema_validate',
      args: {
        schema: {
          type: 'object',
          required: ['goal', 'status', 'score'],
          properties: {
            goal: { type: 'string', minLength: 1 },
            status: { type: 'string', minLength: 1 },
            score: { type: 'integer', minimum: 0, maximum: 100 },
          },
        },
        payload: auditRecord,
      },
      nowMs: nowMs + 4,
    });
    wireLogs.push(schemaOut.outboundLog, schemaOut.inboundLog);
    totalDurationUs += schemaOut.inboundLog.durationUs;

    steps.push({
      stepIndex: steps.length + 1,
      phase: 'observation',
      title: 'Contract Validation via JSON Schema Tool',
      detail: schemaOut.response.result?.content[0]?.text ?? 'validated',
      toolName: 'json_schema_validate',
      durationUs: schemaOut.inboundLog.durationUs,
      timestampMs: nowMs + 4,
    });

    // Step 4: Persist verified execution checkpoint in WASM KV store
    const kvKey = `agent.last_goal.${nowMs % 10000}`;
    const kvOut = this.executeTool.execute({
      requestId: reqId++,
      toolName: 'kv_memory_store',
      args: {
        action: 'set',
        key: kvKey,
        value: primaryObservation,
      },
      nowMs: nowMs + 6,
    });
    wireLogs.push(kvOut.outboundLog, kvOut.inboundLog);
    totalDurationUs += kvOut.inboundLog.durationUs;

    steps.push({
      stepIndex: steps.length + 1,
      phase: 'synthesis',
      title: 'Persist Checkpoint & Synthesize Answer',
      detail: `Stored trace under '${kvKey}'. ${primaryObservation}`,
      toolName: 'kv_memory_store',
      durationUs: kvOut.inboundLog.durationUs,
      timestampMs: nowMs + 6,
    });

    return {
      result: {
        goal: trimmedGoal,
        completed: true,
        summary: primaryObservation,
        steps,
        totalDurationUs,
      },
      wireLogs,
    };
  }
}

const MATH_FUNCTIONS = new Set([
  'sqrt',
  'abs',
  'round',
  'floor',
  'ceil',
  'min',
  'max',
  'clamp',
  'pi',
  'e',
]);

function extractMathExpression(goal: string): string | null {
  const startRegex = /\b(?:sqrt|abs|round|floor|ceil|min|max|clamp|pi|e)\b\s*\(?|\(|[0-9]/gi;
  let match: RegExpExecArray | null;

  while ((match = startRegex.exec(goal)) !== null) {
    let i = match.index;
    let depth = 0;
    let lastValidEnd = -1;

    while (i < goal.length) {
      const ch = goal[i];
      if (ch === undefined) break;

      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if ((ch >= '0' && ch <= '9') || ch === '.') {
        while (i < goal.length && /[0-9.]/.test(goal[i] ?? '')) i += 1;
        // Include optional scientific notation exponent (e.g. 1e2, 2.5e-3)
        if (i < goal.length && (goal[i] === 'e' || goal[i] === 'E')) {
          let j = i + 1;
          if (goal[j] === '+' || goal[j] === '-') j += 1;
          const digitStart = j;
          while (j < goal.length && /[0-9]/.test(goal[j] ?? '')) j += 1;
          if (j > digitStart) {
            i = j;
          }
        }
        lastValidEnd = i;
        continue;
      }
      if (ch === '(') {
        depth += 1;
        i += 1;
        continue;
      }
      if (ch === ')') {
        if (depth === 0) break;
        depth -= 1;
        i += 1;
        lastValidEnd = i;
        continue;
      }
      if ('+-*/%^,'.includes(ch)) {
        i += 1;
        continue;
      }
      if (/[a-zA-Z_]/.test(ch)) {
        const wordMatch = goal.slice(i).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
        const word = wordMatch?.[0];
        if (word !== undefined && MATH_FUNCTIONS.has(word.toLowerCase())) {
          i += word.length;
          lastValidEnd = i;
          continue;
        }
        break;
      }
      break;
    }

    if (depth === 0 && lastValidEnd > match.index) {
      const candidate = goal.slice(match.index, lastValidEnd).trim();
      if (
        /[0-9]/.test(candidate) &&
        (/[+\-*/%^]/.test(candidate) ||
          /(?:sqrt|abs|round|floor|ceil|min|max|clamp)\(/i.test(candidate))
      ) {
        return candidate;
      }
    }
  }
  return null;
}
