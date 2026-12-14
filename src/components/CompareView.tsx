import React, { useMemo, useState } from 'react';
import { Download, Trash2, ArrowRight } from 'lucide-react';
import type { EvaluationRun, VerdictLabel } from '../types/ambs';
import { VerdictPanel } from './VerdictPanel';

interface CompareViewProps {
  runs: EvaluationRun[];
  onDeleteRun: (id: string) => void;
  onClearRuns: () => void;
  onGoToEvaluate: () => void;
}

const VERDICT_FILTERS: Array<'all' | VerdictLabel> = [
  'all',
  'Worth Using',
  'Marginal',
  'Not Worth Using',
];

export const CompareView: React.FC<CompareViewProps> = ({
  runs,
  onDeleteRun,
  onClearRuns,
  onGoToEvaluate,
}) => {
  const [search, setSearch] = useState('');
  const [verdictFilter, setVerdictFilter] = useState<'all' | VerdictLabel>('all');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(runs[0]?.id ?? null);

  const filteredRuns = useMemo(() => {
    const q = search.trim().toLowerCase();
    return runs.filter((run) => {
      if (verdictFilter !== 'all' && run.verdict.label !== verdictFilter) {
        return false;
      }
      if (!q) return true;
      return (
        run.model.toLowerCase().includes(q) ||
        run.settings.profileName.toLowerCase().includes(q) ||
        run.verdict.label.toLowerCase().includes(q)
      );
    });
  }, [runs, search, verdictFilter]);

  const selectedRun =
    filteredRuns.find((r) => r.id === selectedRunId) ?? filteredRuns[0] ?? null;

  const exportCsv = () => {
    const headers = [
      'timestamp',
      'model',
      'profile',
      'temperature',
      'top_p',
      'top_k',
      'num_ctx',
      'repeat_penalty',
      'accuracy_score',
      'performance_score',
      'efficiency_score',
      'cost_factor',
      'verdict_score_v',
      'avg_ttft_ms',
      'avg_decode_tps',
      'verdict',
    ];
    const rows = filteredRuns.map((r) => [
      r.createdAt,
      `"${r.model.replace(/"/g, '""')}"`,
      `"${r.settings.profileName.replace(/"/g, '""')}"`,
      r.settings.temperature,
      r.settings.top_p,
      r.settings.top_k,
      r.settings.num_ctx,
      r.settings.repeat_penalty,
      r.verdict.accuracyScore,
      r.verdict.performanceScore,
      r.verdict.efficiencyScore,
      r.verdict.costFactor,
      r.verdict.compositeScore.toFixed(1),
      Math.round(r.avgTtftMs),
      r.avgDecodeTps.toFixed(2),
      `"${r.verdict.label}"`,
    ]);
    const csv = [headers.join(','), ...rows.map((row) => row.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ambs-comparison-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  if (runs.length === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-lg p-10 text-center max-w-2xl mx-auto mt-6">
        <h2 className="text-lg font-semibold text-slate-900">No Evaluation Runs Yet</h2>
        <p className="text-sm text-slate-600 mt-2 max-w-md mx-auto">
          Run your first Open WebUI model and settings combination to record stream telemetry,
          judge accuracy scores, and side-by-side verdicts.
        </p>
        <button
          type="button"
          onClick={onGoToEvaluate}
          className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 transition-colors"
        >
          Configure Evaluation
          <ArrowRight className="w-4 h-4" />
        </button>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by model or settings profile..."
              className="px-3 py-1.5 text-sm border border-slate-200 rounded-md w-64 focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {VERDICT_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setVerdictFilter(f)}
                  className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 transition-colors ${
                    verdictFilter === f
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f === 'all' ? 'All Verdicts' : f}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={exportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={onClearRuns}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 border border-slate-200 rounded-md hover:bg-red-50 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear History
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Model & Settings Profile</th>
                <th className="py-2.5 px-3">Parameters</th>
                <th className="py-2.5 px-3 text-right">Accuracy</th>
                <th className="py-2.5 px-3 text-right">Perf</th>
                <th className="py-2.5 px-3 text-right">Eff</th>
                <th className="py-2.5 px-3 text-right">Verdict V</th>
                <th className="py-2.5 px-4">Verdict</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredRuns.map((run) => {
                const isSelected = selectedRun?.id === run.id;
                const verdictColor =
                  run.verdict.label === 'Worth Using'
                    ? 'text-emerald-700'
                    : run.verdict.label === 'Marginal'
                      ? 'text-amber-700'
                      : 'text-red-700';

                return (
                  <tr
                    key={run.id}
                    onClick={() => setSelectedRunId(run.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-slate-100/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-slate-900 font-mono text-xs">
                        {run.model}
                      </div>
                      <div className="text-xs text-slate-500">
                        {run.settings.profileName} · {new Date(run.createdAt).toLocaleString()}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      T={run.settings.temperature} · P={run.settings.top_p} · ctx={run.settings.num_ctx}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900">
                      {run.verdict.accuracyScore}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {run.verdict.performanceScore}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                      {run.verdict.efficiencyScore}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {run.verdict.compositeScore.toFixed(1)}
                    </td>
                    <td className={`py-2.5 px-4 text-xs font-semibold whitespace-nowrap ${verdictColor}`}>
                      {run.verdict.label}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteRun(run.id);
                        }}
                        className="text-slate-400 hover:text-red-600 p-1"
                        aria-label={`Delete run ${run.model}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {selectedRun && <VerdictPanel run={selectedRun} />}
    </div>
  );
};
