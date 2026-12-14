import React, { useState } from 'react';
import { Plus, Trash2, RotateCcw } from 'lucide-react';
import type { TestCase, VerdictThresholds } from '../types/ambs';
import { DEFAULT_TEST_SUITE, DEFAULT_THRESHOLDS } from '../data/defaultSuite';

interface SuiteViewProps {
  testSuite: TestCase[];
  onChangeSuite: (suite: TestCase[]) => void;
  thresholds: VerdictThresholds;
  onChangeThresholds: (thresholds: VerdictThresholds) => void;
}

export const SuiteView: React.FC<SuiteViewProps> = ({
  testSuite,
  onChangeSuite,
  thresholds,
  onChangeThresholds,
}) => {
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('Custom');
  const [newPrompt, setNewPrompt] = useState('');
  const [newCriteria, setNewCriteria] = useState('');
  const [newWeight, setNewWeight] = useState(1.0);

  const toggleCase = (id: string) => {
    onChangeSuite(
      testSuite.map((tc) => (tc.id === id ? { ...tc, enabled: !tc.enabled } : tc)),
    );
  };

  const updateCaseField = <K extends keyof TestCase>(
    id: string,
    field: K,
    value: TestCase[K],
  ) => {
    onChangeSuite(
      testSuite.map((tc) => (tc.id === id ? { ...tc, [field]: value } : tc)),
    );
  };

  const removeCase = (id: string) => {
    onChangeSuite(testSuite.filter((tc) => tc.id !== id));
  };

  const addCustomCase = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newPrompt.trim() || !newCriteria.trim()) return;
    const item: TestCase = {
      id: `custom-${Date.now()}`,
      name: newName.trim(),
      category: newCategory.trim() || 'Custom',
      prompt: newPrompt.trim(),
      expectedCriteria: newCriteria.trim(),
      weight: Math.max(0.1, Number(newWeight) || 1.0),
      enabled: true,
    };
    onChangeSuite([...testSuite, item]);
    setNewName('');
    setNewPrompt('');
    setNewCriteria('');
    setNewWeight(1.0);
  };

  const weightSum = thresholds.wAccuracy + thresholds.wPerformance + thresholds.wEfficiency;

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Simplified Verdict Valves (v1.1)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              V = wA·A + wP·P + wE·E (normalized to 0–100) with a hard accuracy gate.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onChangeThresholds(DEFAULT_THRESHOLDS)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Defaults
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-4">
          <label className="block">
            <span className="text-xs font-medium text-slate-700">w_accuracy</span>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={thresholds.wAccuracy}
              onChange={(e) =>
                onChangeThresholds({ ...thresholds, wAccuracy: Number(e.target.value) })
              }
              className="mt-1.5 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">w_performance</span>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={thresholds.wPerformance}
              onChange={(e) =>
                onChangeThresholds({ ...thresholds, wPerformance: Number(e.target.value) })
              }
              className="mt-1.5 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">w_efficiency (100 − C)</span>
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={thresholds.wEfficiency}
              onChange={(e) =>
                onChangeThresholds({ ...thresholds, wEfficiency: Number(e.target.value) })
              }
              className="mt-1.5 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">cost_reference_tokens (C=50)</span>
            <input
              type="number"
              min={100}
              max={32000}
              step={250}
              value={thresholds.costReferenceTokens}
              onChange={(e) =>
                onChangeThresholds({
                  ...thresholds,
                  costReferenceTokens: Number(e.target.value),
                })
              }
              className="mt-1.5 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">min_accuracy_floor</span>
            <input
              type="number"
              min={0}
              max={100}
              value={thresholds.minAccuracyFloor}
              onChange={(e) =>
                onChangeThresholds({
                  ...thresholds,
                  minAccuracyFloor: Number(e.target.value),
                })
              }
              className="mt-1.5 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">threshold_worth (Worth Using)</span>
            <input
              type="number"
              min={1}
              max={100}
              value={thresholds.thresholdWorth}
              onChange={(e) =>
                onChangeThresholds({
                  ...thresholds,
                  thresholdWorth: Number(e.target.value),
                })
              }
              className="mt-1.5 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">threshold_marginal (Marginal)</span>
            <input
              type="number"
              min={1}
              max={100}
              value={thresholds.thresholdMarginal}
              onChange={(e) =>
                onChangeThresholds({
                  ...thresholds,
                  thresholdMarginal: Number(e.target.value),
                })
              }
              className="mt-1.5 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <div className="flex items-end pb-2 text-xs text-slate-500 font-mono tabular-nums">
            Weight sum: {weightSum.toFixed(2)} (auto-normalized to 1.00)
          </div>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Benchmark Prompt Suite</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Enabled prompts are streamed sequentially to Open WebUI and scored by the Judge LLM.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onChangeSuite(DEFAULT_TEST_SUITE)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Restore Default Suite
          </button>
        </div>

        <div className="divide-y divide-slate-200">
          {testSuite.map((tc) => (
            <div key={tc.id} className="p-5 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tc.enabled}
                    onChange={() => toggleCase(tc.id)}
                    className="w-4 h-4 accent-slate-900 rounded"
                  />
                  <span className="text-sm font-semibold text-slate-900">{tc.name}</span>
                  <span className="text-xs text-slate-500">
                    {tc.category} · Weight {tc.weight.toFixed(1)}
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => removeCase(tc.id)}
                  className="text-slate-400 hover:text-red-600 p-1 transition-colors"
                  aria-label={`Remove ${tc.name}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <label className="block">
                  <span className="text-xs font-medium text-slate-600">Prompt</span>
                  <textarea
                    rows={3}
                    value={tc.prompt}
                    onChange={(e) => updateCaseField(tc.id, 'prompt', e.target.value)}
                    className="mt-1 w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-slate-600">
                    Judge Scoring Criteria
                  </span>
                  <textarea
                    rows={3}
                    value={tc.expectedCriteria}
                    onChange={(e) =>
                      updateCaseField(tc.id, 'expectedCriteria', e.target.value)
                    }
                    className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">Add Custom Prompt Case</h3>
        <form onSubmit={addCustomCase} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              placeholder="Case name (e.g. SQL Query Generation)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              required
            />
            <input
              type="text"
              placeholder="Category (e.g. SQL / Coding)"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
            <input
              type="number"
              step="0.1"
              min="0.1"
              max="5"
              value={newWeight}
              onChange={(e) => setNewWeight(Number(e.target.value))}
              className="px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              aria-label="Case weight"
            />
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <textarea
              rows={2}
              placeholder="Prompt sent to Open WebUI model..."
              value={newPrompt}
              onChange={(e) => setNewPrompt(e.target.value)}
              className="px-3 py-2 text-xs font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              required
            />
            <textarea
              rows={2}
              placeholder="Expected criteria for external Judge LLM..."
              value={newCriteria}
              onChange={(e) => setNewCriteria(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              required
            />
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Test Case
          </button>
        </form>
      </section>
    </div>
  );
};
