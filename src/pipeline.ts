import { z } from 'zod';
import type { Conservation, PipelineRun, RunLedger, StepOp } from '@ctx/sdk';
import { computePipelineHash } from './protocol/hash.ts';
import { PipelineRunLedger, type PipelineInput } from './protocol/pipeline.ts';

// Metric pipelines (ctx.pipeline/1): what the tools check and show. Ledgers are
// validated with the collector's protocol schema (./protocol.ts), so a ledger is
// counts and fixed templates only before it goes to the API (see ledgerLeaks in the
// SDK too). Pipelines themselves are compiled by the control plane, never written here.

/** The document's own hash (protocol computePipelineHash), or null when it does not parse as ctx.pipeline/1. */
export function hashOf(doc: unknown): string | null {
  try {
    return computePipelineHash(doc as PipelineInput);
  } catch {
    return null;
  }
}

/** A ledger as an agent reports it: the protocol ledger, recorded as self-reported whatever it says. */
export const ReportedLedger = PipelineRunLedger.extend({ executor: z.literal('self-reported').default('self-reported') });

export interface GuardBadge {
  step: string;
  guard: string;
  outcome: 'pass' | 'warn' | 'fail';
  text: string | null;
}
export interface StepSummary {
  step: string;
  op: StepOp;
  rowsIn: number;
  rowsOut: number;
  conservation: Conservation;
  opaque: boolean;
  badges: GuardBadge[];
}
export interface PipelineSummary {
  pipeline: string;
  run: string;
  status: RunLedger['status'];
  /** runner: this server ran it; agent: the agent passed in a ledger of its own (self-reported). */
  executor: 'runner' | 'agent';
  signed: boolean;
  tone: 'ok' | 'warn' | 'bad';
  label: string;
  window: { from: string; to: string } | null;
  steps: StepSummary[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One summary line and per-step rows (conservation plus guard badges) from a ledger. */
export function summarize(ledger: RunLedger, executor: 'runner' | 'agent'): PipelineSummary {
  const steps: StepSummary[] = Object.entries(ledger.steps).map(([step, s]) => {
    const badges: GuardBadge[] = Object.entries(s.guards ?? {}).flatMap(([guard, outcome]) => (outcome ? [{ step, guard, outcome, text: null }] : []));
    if (s.warning) {
      // Warnings are templates that start with the guard's name ("matchRate 0.971 >= 0.9").
      const guard = /^[A-Za-z]+/.exec(s.warning)?.[0] ?? 'warning';
      const known = badges.find((b) => b.guard === guard);
      if (known) known.text = s.warning;
      else badges.push({ step, guard, outcome: 'warn', text: s.warning });
    }
    return { step, op: s.op, rowsIn: s.rows_in, rowsOut: s.rows_out, conservation: s.conservation, opaque: Boolean(s.opaque), badges };
  });
  const f = ledger.failure;
  if (f?.step && f.guard) {
    const step = steps.find((s) => s.step === f.step);
    const known = step?.badges.find((b) => b.guard === f.guard);
    if (known) Object.assign(known, { outcome: 'fail', text: f.message });
    else step?.badges.push({ step: f.step, guard: f.guard, outcome: 'fail', text: f.message });
  }

  const badges = steps.flatMap((s) => s.badges);
  const warns = badges.filter((b) => b.outcome === 'warn');
  const passed = badges.filter((b) => b.outcome === 'pass').length;
  const violated = steps.filter((s) => s.conservation === 'violated').map((s) => s.step);
  const unverifiable = steps.filter((s) => s.conservation === 'unverifiable').length;
  const by = executor === 'agent' ? ' (self-reported)' : '';
  let label: string;
  let tone: PipelineSummary['tone'];
  if (ledger.status === 'failed') {
    tone = 'bad';
    const where = f?.guard && f.step ? `${f.guard} on step ${f.step}` : (f?.code ?? 'unknown failure');
    label = `Pipeline failed${by}: ${where}${f?.message ? ` (${f.message})` : ''}`;
  } else {
    const warnings = Math.max(ledger.warnings ?? 0, warns.length);
    const parts = [
      passed ? `${plural(passed, 'guard')} passed` : '',
      warnings ? `${plural(warnings, 'warning')}${warns[0]?.text ? `: ${warns[0].text}` : ''}` : '',
      violated.length ? `rows not accounted for in ${violated.join(', ')}` : '',
      unverifiable ? `${plural(unverifiable, 'step')} unverifiable` : '',
    ].filter(Boolean);
    const head = ledger.status === 'unverified' ? `Pipeline run unverified${by}${ledger.signed ? '' : ': unsigned'}` : `Pipeline verified${by}`;
    label = `${head}${parts.length ? `, ${parts.join(', ')}` : ''}`;
    tone = violated.length ? 'bad' : ledger.status === 'ok' && !warnings ? 'ok' : 'warn';
  }
  return { pipeline: ledger.pipeline, run: ledger.run, status: ledger.status, executor, signed: ledger.signed, tone, label, window: ledger.window ?? null, steps };
}

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const MAX_TEXT_ROWS = 50;
const MARK: Record<Conservation, string> = { holds: 'ok', violated: 'VIOLATED', unverifiable: 'unverifiable' };

/** run_pipeline's text: the result table, the run's verdict, then each step's accounting. */
export function runText(run: PipelineRun, summary: PipelineSummary, reported: string): string {
  const out: string[] = [summary.label];
  if (summary.window) out.push(`Window: [${summary.window.from}, ${summary.window.to})`);
  const r = run.result;
  if (r && r.columns.length) {
    const shown = r.rows.slice(0, MAX_TEXT_ROWS);
    out.push(
      [`| ${r.columns.map((c) => esc(c.label ?? c.name)).join(' | ')} |`, `| ${r.columns.map(() => '---').join(' | ')} |`, ...shown.map((row) => `| ${r.columns.map((_, i) => esc(String(row[i] ?? ''))).join(' | ')} |`)].join('\n') +
        (r.rows.length > shown.length ? `\n(${r.rows.length - shown.length} more rows in structuredContent)` : ''),
    );
  } else out.push('No result: the run did not produce one.');
  out.push(
    summary.steps
      .map((s) => {
        const notes = s.badges.filter((b) => b.outcome !== 'pass').map((b) => `${b.outcome === 'fail' ? 'FAIL' : 'warn'} ${b.guard}${b.text ? `: ${b.text}` : ''}`);
        return `- ${s.step} (${s.op}): ${s.rowsIn} → ${s.rowsOut} rows, conservation ${MARK[s.conservation]}${notes.length ? `; ${notes.join('; ')}` : ''}`;
      })
      .join('\n'),
  );
  out.push(reported);
  return out.join('\n\n');
}
