import { useEffect, useRef, useState } from 'react';
import { SlidersHorizontal, Table2, ListChecks, Play, Square } from 'lucide-react';
import type {
  CaseResult,
  EvaluationRun,
  JudgeConfig,
  ModelSettings,
  OpenWebUIConfig,
  StreamTelemetry,
  TestCase,
  VerdictThresholds,
} from './types/ambs';
import {
  DEFAULT_TEST_SUITE,
  DEFAULT_THRESHOLDS,
  SETTINGS_PRESETS,
} from './data/defaultSuite';
import { computeRunVerdict } from './utils/telemetry';
import { scoreWithJudge, streamOpenWebUICase } from './utils/openwebuiClient';
import { EvaluateView } from './components/EvaluateView';
import { CompareView } from './components/CompareView';
import { SuiteView } from './components/SuiteView';

type NavTab = 'evaluate' | 'compare' | 'suite';

const STORAGE_KEYS = {
  openWebUI: 'ambs.openwebui.v1',
  settings: 'ambs.settings.v1',
  judge: 'ambs.judge.v1',
  suite: 'ambs.suite.v1',
  thresholds: 'ambs.thresholds.v2',
  runs: 'ambs.runs.v2',
};

function loadStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('evaluate');
  const [geminiConfigured, setGeminiConfigured] = useState(true);

  const [openWebUI, setOpenWebUI] = useState<OpenWebUIConfig>(() =>
    loadStored<OpenWebUIConfig>(STORAGE_KEYS.openWebUI, {
      baseUrl: 'http://localhost:8080',
      apiKey: '',
      model: '',
      transport: 'browser',
    }),
  );

  const [settings, setSettings] = useState<ModelSettings>(() =>
    loadStored<ModelSettings>(STORAGE_KEYS.settings, SETTINGS_PRESETS[0].settings),
  );

  const [judgeConfig, setJudgeConfig] = useState<JudgeConfig>(() =>
    loadStored<JudgeConfig>(STORAGE_KEYS.judge, {
      provider: 'gemini',
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiApiKey: '',
      openaiModel: 'gpt-4o-mini',
      openaiBrowserDirect: false,
    }),
  );

  const [testSuite, setTestSuite] = useState<TestCase[]>(() =>
    loadStored<TestCase[]>(STORAGE_KEYS.suite, DEFAULT_TEST_SUITE),
  );

  const [thresholds, setThresholds] = useState<VerdictThresholds>(() =>
    loadStored<VerdictThresholds>(STORAGE_KEYS.thresholds, DEFAULT_THRESHOLDS),
  );

  const [runs, setRuns] = useState<EvaluationRun[]>(() =>
    loadStored<EvaluationRun[]>(STORAGE_KEYS.runs, []),
  );

  const [isRunning, setIsRunning] = useState(false);
  const [runStatusText, setRunStatusText] = useState('');
  const [liveCaseName, setLiveCaseName] = useState('');
  const [liveOutput, setLiveOutput] = useState('');
  const [liveTelemetry, setLiveTelemetry] = useState<StreamTelemetry | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [latestRun, setLatestRun] = useState<EvaluationRun | null>(() => runs[0] ?? null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((d: { geminiConfigured?: boolean }) => {
        if (typeof d.geminiConfigured === 'boolean') {
          setGeminiConfigured(d.geminiConfigured);
        }
      })
      .catch(() => {
        // ignore health check error on initial boot
      });
  }, []);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.openWebUI, JSON.stringify(openWebUI));
  }, [openWebUI]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.judge, JSON.stringify(judgeConfig));
  }, [judgeConfig]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.suite, JSON.stringify(testSuite));
  }, [testSuite]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.thresholds, JSON.stringify(thresholds));
  }, [thresholds]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.runs, JSON.stringify(runs));
  }, [runs]);

  const handleAbortRun = () => {
    abortRef.current?.abort();
    setIsRunning(false);
    setRunStatusText('Aborted by user');
  };

  const handleStartRun = async () => {
    setRunError(null);
    const enabledCases = testSuite.filter((tc) => tc.enabled);
    if (enabledCases.length === 0) {
      setRunError('Enable at least one test case in Suite & Rubric before running.');
      return;
    }
    if (!openWebUI.baseUrl.trim()) {
      setRunError('Enter your Open WebUI Base URL before starting an evaluation.');
      return;
    }
    if (!openWebUI.model.trim()) {
      setRunError('Enter or fetch a Target Model ID from Open WebUI.');
      return;
    }

    setActiveTab('evaluate');
    const controller = new AbortController();
    abortRef.current = controller;
    setIsRunning(true);

    const caseResults: CaseResult[] = [];
    const weights: number[] = [];

    try {
      for (let i = 0; i < enabledCases.length; i++) {
        if (controller.signal.aborted) break;
        const tc = enabledCases[i];
        setLiveCaseName(`Case ${i + 1} of ${enabledCases.length}: ${tc.name}`);
        setRunStatusText('Streaming completion from Open WebUI...');
        setLiveOutput('');
        setLiveTelemetry(null);

        let output = '';
        let telemetry: StreamTelemetry = {
          ttftMs: 0,
          totalLatencyMs: 0,
          decodeTimeMs: 0,
          decodeTps: 0,
          wallTps: 0,
          chunkThroughput: 0,
          completionTokens: 0,
          promptTokens: 0,
          totalTokens: 0,
          usageEstimated: true,
          streaming: true,
          finishReason: null,
          toolCalls: 0,
          chunkCount: 0,
          meanItlMs: 0,
          p95ItlMs: 0,
          chunkLatenciesMs: [],
        };
        let streamError: string | undefined;

        try {
          const streamed = await streamOpenWebUICase({
            config: openWebUI,
            settings,
            testCase: tc,
            signal: controller.signal,
            onToken: (text, live) => {
              setLiveOutput(text);
              setLiveTelemetry(live);
            },
          });
          output = streamed.output;
          telemetry = streamed.telemetry;
        } catch (err) {
          if (controller.signal.aborted) {
            throw err;
          }
          streamError = err instanceof Error ? err.message : 'Open WebUI stream failed';
          if (i === 0) {
            throw new Error(streamError);
          }
        }

        let judge = null;
        let judgeError: string | undefined;
        if (!streamError) {
          setRunStatusText('Scoring accuracy with External Judge LLM...');
          try {
            judge = await scoreWithJudge({
              judgeConfig,
              testCase: tc,
              modelOutput: output,
            });
          } catch (err) {
            judgeError = err instanceof Error ? err.message : 'Judge scoring failed';
          }
        }

        caseResults.push({
          caseId: tc.id,
          caseName: tc.name,
          category: tc.category,
          prompt: tc.prompt,
          output,
          telemetry,
          judge,
          judgeError,
          streamError,
        });
        weights.push(tc.weight);
      }

      if (controller.signal.aborted) {
        return;
      }

      const validCases = caseResults.filter((c) => !c.streamError);
      const avgTtftMs =
        validCases.length > 0
          ? validCases.reduce((s, r) => s + r.telemetry.ttftMs, 0) / validCases.length
          : 0;
      const avgDecodeTps =
        validCases.length > 0
          ? validCases.reduce((s, r) => s + r.telemetry.decodeTps, 0) / validCases.length
          : 0;
      const avgWallTps =
        validCases.length > 0
          ? validCases.reduce((s, r) => s + r.telemetry.wallTps, 0) / validCases.length
          : 0;
      const avgP95ItlMs =
        validCases.length > 0
          ? validCases.reduce((s, r) => s + r.telemetry.p95ItlMs, 0) / validCases.length
          : 0;
      const totalTokens = validCases.reduce(
        (s, r) => s + r.telemetry.totalTokens,
        0,
      );

      const verdict = computeRunVerdict(caseResults, weights, thresholds);

      const completedRun: EvaluationRun = {
        id: `run-${Date.now()}`,
        createdAt: new Date().toISOString(),
        model: openWebUI.model.trim(),
        baseUrl: openWebUI.baseUrl.trim(),
        transport: openWebUI.transport,
        judgeProvider: judgeConfig.provider,
        settings: { ...settings },
        thresholds: { ...thresholds },
        caseResults,
        avgTtftMs,
        avgDecodeTps,
        avgWallTps,
        avgP95ItlMs,
        totalTokens,
        verdict,
      };

      setLatestRun(completedRun);
      setRuns((prev) => [completedRun, ...prev]);
    } catch (err) {
      if (!controller.signal.aborted) {
        setRunError(err instanceof Error ? err.message : 'Evaluation run failed');
      }
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const tabTitles: Record<NavTab, string> = {
    evaluate: 'Evaluate Model & Settings',
    compare: 'Compare Evaluated Runs',
    suite: 'Benchmark Suite & Rubric',
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50 text-slate-900">
      <aside className="w-full lg:w-60 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 shrink-0 flex flex-col justify-between">
        <div>
          <div className="px-5 py-4 border-b border-slate-200">
            <a
              href="#evaluate"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab('evaluate');
              }}
              className="text-lg font-bold tracking-tight text-slate-900 font-display whitespace-nowrap"
            >
              ambs
            </a>
          </div>

          <nav className="p-3 flex lg:flex-col gap-1 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('evaluate')}
              className={`flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'evaluate'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4 shrink-0" />
              Evaluate
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('compare')}
              className={`flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'compare'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Table2 className="w-4 h-4 shrink-0" />
              Compare Runs ({runs.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('suite')}
              className={`flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'suite'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <ListChecks className="w-4 h-4 shrink-0" />
              Suite & Rubric
            </button>
          </nav>
        </div>

        <div className="hidden lg:block p-4 border-t border-slate-200 text-xs text-slate-500 space-y-1">
          <div className="font-medium text-slate-700">Verdict Valves</div>
          <div className="font-mono tabular-nums">
            Worth ≥ {thresholds.thresholdWorth} · Marginal ≥ {thresholds.thresholdMarginal}
          </div>
          <div className="font-mono tabular-nums">
            Accuracy Floor: {thresholds.minAccuracyFloor}/100
          </div>
          <div className="font-mono tabular-nums">
            Cost Ref: {thresholds.costReferenceTokens} tok
          </div>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between gap-4">
          <div className="text-sm text-slate-500 flex items-center gap-2 min-w-0">
            <span className="font-medium text-slate-900 truncate">
              {tabTitles[activeTab]}
            </span>
            <span aria-hidden="true">/</span>
            <span className="truncate font-mono text-xs">
              {openWebUI.model || 'No model selected'}
            </span>
          </div>

          <div className="shrink-0">
            {isRunning ? (
              <button
                type="button"
                onClick={handleAbortRun}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-red-600 text-white rounded-md hover:bg-red-700 whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                Stop Evaluation
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartRun}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                Run Evaluation
              </button>
            )}
          </div>
        </header>

        <main className="p-6 max-w-[1400px] w-full mx-auto flex-1">
          {activeTab === 'evaluate' && (
            <EvaluateView
              openWebUI={openWebUI}
              onChangeOpenWebUI={setOpenWebUI}
              settings={settings}
              onChangeSettings={setSettings}
              judgeConfig={judgeConfig}
              onChangeJudgeConfig={setJudgeConfig}
              testSuite={testSuite}
              geminiConfigured={geminiConfigured}
              isRunning={isRunning}
              runStatusText={runStatusText}
              liveCaseName={liveCaseName}
              liveOutput={liveOutput}
              liveTelemetry={liveTelemetry}
              runError={runError}
              latestRun={latestRun}
              onStartRun={handleStartRun}
              onAbortRun={handleAbortRun}
            />
          )}

          {activeTab === 'compare' && (
            <CompareView
              runs={runs}
              onDeleteRun={(id) => {
                setRuns((prev) => prev.filter((r) => r.id !== id));
                if (latestRun?.id === id) {
                  setLatestRun(null);
                }
              }}
              onClearRuns={() => {
                setRuns([]);
                setLatestRun(null);
              }}
              onGoToEvaluate={() => setActiveTab('evaluate')}
            />
          )}

          {activeTab === 'suite' && (
            <SuiteView
              testSuite={testSuite}
              onChangeSuite={setTestSuite}
              thresholds={thresholds}
              onChangeThresholds={setThresholds}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
