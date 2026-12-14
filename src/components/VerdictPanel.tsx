import React, { useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, ChevronDown, ChevronRight } from 'lucide-react';
import type { EvaluationRun, VerdictLabel } from '../types/ambs';
import { LatencySparkline } from './LatencySparkline';

interface VerdictPanelProps {
  run: EvaluationRun;
}

function getVerdictStyle(label: VerdictLabel): {
  textClass: string;
  surfaceClass: string;
  Icon: React.FC<{ className?: string }>;
} {
  if (label === 'Worth Using') {
    return {
      textClass: 'text-emerald-700',
      surfaceClass: 'bg-emerald-50 border-emerald-200',
      Icon: CheckCircle2,
    };
  }
  if (label === 'Marginal') {
    return {
      textClass: 'text-amber-700',
      surfaceClass: 'bg-amber-50 border-amber-200',
      Icon: AlertTriangle,
    };
  }
  return {
    textClass: 'text-red-700',
    surfaceClass: 'bg-red-50 border-red-200',
    Icon: XCircle,
  };
}

export const VerdictPanel: React.FC<VerdictPanelProps> = ({ run }) => {
  const [expandedCaseId, setExpandedCaseId] = useState<string | null>(
    run.caseResults[0]?.caseId ?? null,
  );
  const { verdict } = run;
  const style = getVerdictStyle(verdict.label);
  const VerdictIcon = style.Icon;

  const avgTotalTokens =
    run.caseResults.length > 0
      ? Math.round(
          run.caseResults.reduce((s, r) => s + r.telemetry.totalTokens, 0) /
            run.caseResults.length,
        )
      : run.totalTokens;

  return (
    <div className="space-y-6">
      <section className={`border rounded-lg p-6 ${style.surfaceClass}`}>
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="font-semibold text-slate-800">AMBS</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{run.model}</span>
              <span aria-hidden="true">·</span>
              <span>{run.settings.profileName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                temp={run.settings.temperature} · top_p={run.settings.top_p} · ctx={run.settings.num_ctx}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <VerdictIcon className={`w-6 h-6 shrink-0 ${style.textClass}`} />
              <h2 className={`text-2xl font-semibold tracking-tight ${style.textClass}`}>
                {verdict.label}
              </h2>
            </div>
            <p className="text-sm text-slate-700 leading-relaxed">{verdict.rationale}</p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-5 border-t lg:border-t-0 lg:border-l border-slate-200/80 pt-4 lg:pt-0 lg:pl-6 shrink-0">
            <div>
              <div className="text-xs text-slate-500">Verdict V</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                {verdict.compositeScore.toFixed(1)}
                <span className="text-xs font-normal text-slate-500">/100</span>
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Accuracy A</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                {verdict.accuracyScore}
                <span className="text-xs font-normal text-slate-500">/100</span>
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Performance P</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                {verdict.performanceScore}
                <span className="text-xs font-normal text-slate-500">/100</span>
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Efficiency E</div>
              <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                {verdict.efficiencyScore}
                <span className="text-xs font-normal text-slate-500">/100</span>
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-6 pt-5 border-t border-slate-200/80 text-sm">
          <div>
            <div className="text-xs text-slate-500">Avg TTFT</div>
            <div className="font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              {Math.round(run.avgTtftMs)} ms
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Decode Throughput</div>
            <div className="font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              {run.avgDecodeTps.toFixed(1)} tok/s
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Avg Tokens / Case</div>
            <div className="font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              {avgTotalTokens} @ {run.thresholds.costReferenceTokens} ref
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Cost Factor C</div>
            <div className="font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              {verdict.costFactor}/100
            </div>
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-slate-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-600">
          <span className="font-mono tabular-nums">{verdict.formulaText}</span>
          <span>Accuracy floor: {run.thresholds.minAccuracyFloor}/100</span>
        </div>

        {verdict.warnings.length > 0 && (
          <div className="mt-4 pt-4 border-t border-slate-200/80">
            <div className="text-xs font-semibold text-amber-800 mb-1">Telemetry Notices</div>
            <ul className="space-y-1 text-xs text-amber-900 list-disc pl-5">
              {verdict.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Per-Case Accuracy & Stream Telemetry
          </h3>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {run.caseResults.length} cases · Judge: {run.judgeProvider}
          </span>
        </div>

        <div className="divide-y divide-slate-200">
          {run.caseResults.map((c) => {
            const isExpanded = expandedCaseId === c.caseId;
            return (
              <div key={c.caseId}>
                <button
                  type="button"
                  onClick={() => setExpandedCaseId(isExpanded ? null : c.caseId)}
                  className="w-full px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-slate-50 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">
                        {c.caseName}
                      </div>
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                        <span>{c.category}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {Math.round(c.telemetry.ttftMs)} ms TTFT
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {c.telemetry.decodeTps.toFixed(1)} tok/s
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {c.telemetry.totalTokens} tok
                          {c.telemetry.usageEstimated ? ' (est.)' : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right font-mono tabular-nums text-sm">
                    {c.streamError ? (
                      <span className="text-red-600 text-xs font-sans font-medium">
                        Stream error
                      </span>
                    ) : c.judge ? (
                      <span className="font-semibold text-slate-900">
                        {c.judge.accuracy_score}/100
                      </span>
                    ) : (
                      <span className="text-amber-700 text-xs font-sans font-medium">
                        Judge skipped
                      </span>
                    )}
                  </div>
                </button>

                {isExpanded && (
                  <div className="px-5 pb-5 pt-2 bg-slate-50/70 border-t border-slate-100 space-y-4">
                    {c.streamError && (
                      <div className="border border-red-200 bg-red-50 rounded-md p-3 text-xs text-red-700">
                        Stream error: {c.streamError}
                      </div>
                    )}
                    {c.judgeError && (
                      <div className="border border-amber-200 bg-amber-50 rounded-md p-3 text-xs text-amber-800">
                        Judge error: {c.judgeError}
                      </div>
                    )}

                    {c.judge && (
                      <div className="space-y-3 pt-1">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <div className="border border-slate-200 bg-white rounded-md p-3">
                            <div className="text-xs text-slate-500">Accuracy</div>
                            <div className="text-base font-semibold font-mono tabular-nums text-slate-900">
                              {c.judge.accuracy_score}/100
                            </div>
                          </div>
                          <div className="border border-slate-200 bg-white rounded-md p-3">
                            <div className="text-xs text-slate-500">Factuality</div>
                            <div className="text-base font-semibold font-mono tabular-nums text-slate-900">
                              {c.judge.factuality}/100
                            </div>
                          </div>
                          <div className="border border-slate-200 bg-white rounded-md p-3">
                            <div className="text-xs text-slate-500">Completeness</div>
                            <div className="text-base font-semibold font-mono tabular-nums text-slate-900">
                              {c.judge.completeness}/100
                            </div>
                          </div>
                          <div className="border border-slate-200 bg-white rounded-md p-3">
                            <div className="text-xs text-slate-500">Instruction</div>
                            <div className="text-base font-semibold font-mono tabular-nums text-slate-900">
                              {c.judge.instruction_following}/100
                            </div>
                          </div>
                        </div>

                        <div className="border border-slate-200 bg-white rounded-md p-3.5 text-xs text-slate-700">
                          <span className="font-semibold text-slate-900">Judge reason: </span>
                          {c.judge.reason}
                        </div>
                      </div>
                    )}

                    <LatencySparkline latenciesMs={c.telemetry.chunkLatenciesMs} height={64} />

                    <div>
                      <div className="text-xs font-medium text-slate-600 mb-1.5">
                        Model Output
                      </div>
                      <pre className="border border-slate-200 bg-white rounded-md p-3.5 text-xs text-slate-800 whitespace-pre-wrap font-mono max-h-60 overflow-y-auto">
                        {c.output || '(no output captured)'}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
