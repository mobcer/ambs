import React, { useState } from 'react';
import { RefreshCw, Play, Square, AlertCircle } from 'lucide-react';
import type {
  EvaluationRun,
  JudgeConfig,
  ModelSettings,
  OpenWebUIConfig,
  StreamTelemetry,
  TestCase,
} from '../types/ambs';
import { SETTINGS_PRESETS } from '../data/defaultSuite';
import { fetchOpenWebUIModels, type DiscoveredModel } from '../utils/openwebuiClient';
import { LatencySparkline } from './LatencySparkline';
import { VerdictPanel } from './VerdictPanel';

interface EvaluateViewProps {
  openWebUI: OpenWebUIConfig;
  onChangeOpenWebUI: (cfg: OpenWebUIConfig) => void;
  settings: ModelSettings;
  onChangeSettings: (s: ModelSettings) => void;
  judgeConfig: JudgeConfig;
  onChangeJudgeConfig: (j: JudgeConfig) => void;
  testSuite: TestCase[];
  geminiConfigured: boolean;
  isRunning: boolean;
  runStatusText: string;
  liveCaseName: string;
  liveOutput: string;
  liveTelemetry: StreamTelemetry | null;
  runError: string | null;
  latestRun: EvaluationRun | null;
  onStartRun: () => void;
  onAbortRun: () => void;
}

export const EvaluateView: React.FC<EvaluateViewProps> = ({
  openWebUI,
  onChangeOpenWebUI,
  settings,
  onChangeSettings,
  judgeConfig,
  onChangeJudgeConfig,
  testSuite,
  geminiConfigured,
  isRunning,
  runStatusText,
  liveCaseName,
  liveOutput,
  liveTelemetry,
  runError,
  latestRun,
  onStartRun,
  onAbortRun,
}) => {
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  const enabledCases = testSuite.filter((tc) => tc.enabled);

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setModelsError(null);
    try {
      const list = await fetchOpenWebUIModels(openWebUI);
      setDiscoveredModels(list);
      if (list.length > 0 && !openWebUI.model.trim()) {
        onChangeOpenWebUI({ ...openWebUI, model: list[0].id });
      }
    } catch (err) {
      setModelsError(err instanceof Error ? err.message : 'Unable to fetch models.');
    } finally {
      setFetchingModels(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left Configuration Column */}
      <div className="xl:col-span-5 space-y-5">
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Open WebUI Target</h2>
              <p className="text-xs text-slate-500">
                Connect to your Open WebUI instance to stream completions.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <span className="text-xs font-medium text-slate-700 block mb-1.5">
                Connection Transport
              </span>
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => onChangeOpenWebUI({ ...openWebUI, transport: 'browser' })}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    openWebUI.transport === 'browser'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Browser Direct (localhost/LAN)
                </button>
                <button
                  type="button"
                  onClick={() => onChangeOpenWebUI({ ...openWebUI, transport: 'proxy' })}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    openWebUI.transport === 'proxy'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Server Proxy (Public URL)
                </button>
              </div>
            </div>

            <label className="block">
              <span className="text-xs font-medium text-slate-700">Open WebUI Base URL</span>
              <input
                type="url"
                value={openWebUI.baseUrl}
                onChange={(e) => onChangeOpenWebUI({ ...openWebUI, baseUrl: e.target.value })}
                placeholder="http://localhost:8080"
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-700">
                Open WebUI API Key (Bearer token, optional)
              </span>
              <input
                type="password"
                value={openWebUI.apiKey}
                onChange={(e) => onChangeOpenWebUI({ ...openWebUI, apiKey: e.target.value })}
                placeholder="sk-..."
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </label>

            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-slate-700">Target Model ID</span>
                <button
                  type="button"
                  onClick={handleFetchModels}
                  disabled={fetchingModels}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${fetchingModels ? 'animate-spin' : ''}`} />
                  {fetchingModels ? 'Loading...' : 'Fetch Models'}
                </button>
              </div>

              {discoveredModels.length > 0 ? (
                <select
                  value={openWebUI.model}
                  onChange={(e) => onChangeOpenWebUI({ ...openWebUI, model: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  {discoveredModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name !== m.id ? `${m.name} (${m.id})` : m.id}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={openWebUI.model}
                  onChange={(e) => onChangeOpenWebUI({ ...openWebUI, model: e.target.value })}
                  placeholder="qwen2.5:14b-instruct"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              )}

              {modelsError && (
                <p className="mt-1.5 text-xs text-red-600">{modelsError}</p>
              )}
            </div>
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Settings Combination</h2>
              <p className="text-xs text-slate-500">
                Parameters passed in Open WebUI payload and Ollama options.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {SETTINGS_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChangeSettings({ ...preset.settings })}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                  settings.profileName === preset.label
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">Profile Label</span>
            <input
              type="text"
              value={settings.profileName}
              onChange={(e) =>
                onChangeSettings({ ...settings, profileName: e.target.value })
              }
              className="mt-1 w-full px-3 py-1.5 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <label className="block">
              <span className="text-xs text-slate-600">temperature</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="2"
                value={settings.temperature}
                onChange={(e) =>
                  onChangeSettings({ ...settings, temperature: Number(e.target.value) })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-600">top_p</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={settings.top_p}
                onChange={(e) =>
                  onChangeSettings({ ...settings, top_p: Number(e.target.value) })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-600">top_k</span>
              <input
                type="number"
                step="1"
                min="1"
                max="200"
                value={settings.top_k}
                onChange={(e) =>
                  onChangeSettings({ ...settings, top_k: Number(e.target.value) })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-600">num_ctx</span>
              <input
                type="number"
                step="1024"
                min="512"
                max="131072"
                value={settings.num_ctx}
                onChange={(e) =>
                  onChangeSettings({ ...settings, num_ctx: Number(e.target.value) })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-600">repeat_penalty</span>
              <input
                type="number"
                step="0.02"
                min="0.8"
                max="2"
                value={settings.repeat_penalty}
                onChange={(e) =>
                  onChangeSettings({ ...settings, repeat_penalty: Number(e.target.value) })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-600">max_tokens</span>
              <input
                type="number"
                step="128"
                min="64"
                max="16384"
                value={settings.max_tokens}
                onChange={(e) =>
                  onChangeSettings({ ...settings, max_tokens: Number(e.target.value) })
                }
                className="mt-1 w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </label>
          </div>

          <label className="block">
            <span className="text-xs font-medium text-slate-700">System Prompt</span>
            <textarea
              rows={2}
              value={settings.system_prompt}
              onChange={(e) =>
                onChangeSettings({ ...settings, system_prompt: e.target.value })
              }
              className="mt-1 w-full px-3 py-2 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </label>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="pb-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">External Judge LLM</h2>
            <p className="text-xs text-slate-500">
              Scores response accuracy against your benchmark rubric.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => onChangeJudgeConfig({ ...judgeConfig, provider: 'gemini' })}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                judgeConfig.provider === 'gemini'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Gemini (Server-Side)
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeJudgeConfig({ ...judgeConfig, provider: 'openai-compatible' })
              }
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                judgeConfig.provider === 'openai-compatible'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              OpenAI-Compatible
            </button>
          </div>

          {judgeConfig.provider === 'gemini' ? (
            <div className="text-xs text-slate-600 border border-slate-200 bg-slate-50 rounded-md p-3">
              <div className="font-medium text-slate-900">
                Judge Model: Gemini 4 Hydrogen (structured JSON rubric)
              </div>
              <p className="mt-1">
                {geminiConfigured
                  ? 'Server environment is ready to score evaluated outputs.'
                  : 'GEMINI_API_KEY is not currently set in the server environment. Configure it in Settings > Secrets or switch to an OpenAI-compatible external judge.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <label className="block">
                <span className="text-xs font-medium text-slate-700">Judge Base URL</span>
                <input
                  type="url"
                  value={judgeConfig.openaiBaseUrl}
                  onChange={(e) =>
                    onChangeJudgeConfig({ ...judgeConfig, openaiBaseUrl: e.target.value })
                  }
                  placeholder="https://api.openai.com/v1"
                  className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-700">Judge Model ID</span>
                <input
                  type="text"
                  value={judgeConfig.openaiModel}
                  onChange={(e) =>
                    onChangeJudgeConfig({ ...judgeConfig, openaiModel: e.target.value })
                  }
                  placeholder="gpt-4.1-mini"
                  className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-700">
                  Judge API Key (optional)
                </span>
                <input
                  type="password"
                  value={judgeConfig.openaiApiKey}
                  onChange={(e) =>
                    onChangeJudgeConfig({ ...judgeConfig, openaiApiKey: e.target.value })
                  }
                  placeholder="sk-..."
                  className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-md"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={judgeConfig.openaiBrowserDirect}
                  onChange={(e) =>
                    onChangeJudgeConfig({
                      ...judgeConfig,
                      openaiBrowserDirect: e.target.checked,
                    })
                  }
                  className="w-4 h-4 accent-slate-900 rounded"
                />
                Call external judge directly from browser (for localhost/LAN judges)
              </label>
            </div>
          )}
        </section>
      </div>

      {/* Right Telemetry & Verdict Column */}
      <div className="xl:col-span-7 space-y-5">
        {runError && (
          <div className="border border-red-200 bg-red-50 rounded-lg p-4 flex items-start gap-3 text-sm text-red-800">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">Evaluation Stopped</div>
              <div className="text-xs mt-0.5 text-red-700">{runError}</div>
            </div>
          </div>
        )}

        {isRunning && (
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2.5">
                <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse" />
                <div>
                  <div className="text-sm font-semibold text-slate-900">{liveCaseName}</div>
                  <div className="text-xs text-slate-500">{runStatusText}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={onAbortRun}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-red-600 text-white rounded-md hover:bg-red-700 whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                Stop Run
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="border border-slate-200 rounded-md p-3">
                <div className="text-xs text-slate-500">TTFT</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {liveTelemetry ? `${Math.round(liveTelemetry.ttftMs)} ms` : '—'}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3">
                <div className="text-xs text-slate-500">Decode Speed</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {liveTelemetry ? `${liveTelemetry.decodeTps.toFixed(1)} tok/s` : '—'}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3">
                <div className="text-xs text-slate-500">Tokens</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {liveTelemetry ? liveTelemetry.completionTokens : 0}
                </div>
              </div>
              <div className="border border-slate-200 rounded-md p-3">
                <div className="text-xs text-slate-500">p95 Chunk Gap</div>
                <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                  {liveTelemetry ? `${Math.round(liveTelemetry.p95ItlMs)} ms` : '—'}
                </div>
              </div>
            </div>

            <LatencySparkline latenciesMs={liveTelemetry?.chunkLatenciesMs ?? []} />

            <div>
              <div className="text-xs font-medium text-slate-600 mb-1.5">
                Live Stream Output
              </div>
              <pre className="border border-slate-200 bg-slate-50 rounded-md p-3.5 text-xs font-mono text-slate-800 whitespace-pre-wrap max-h-72 overflow-y-auto">
                {liveOutput || 'Waiting for first token...'}
              </pre>
            </div>
          </section>
        )}

        {!isRunning && latestRun && <VerdictPanel run={latestRun} />}

        {!isRunning && !latestRun && (
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-slate-900">
                Ready to Evaluate Open WebUI Setup
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
                ambs streams each prompt in your active benchmark suite directly from Open WebUI,
                records local chunk timing (TTFT, decode tok/s, inter-token p95 jitter), scores
                output accuracy with an external Judge LLM, and renders a clear verdict on whether
                the configuration is worth using.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-200 text-sm">
              <div>
                <div className="text-xs text-slate-500">Active Benchmark Suite</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                  {enabledCases.length} enabled prompts
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Target Model</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5 truncate">
                  {openWebUI.model || 'Not specified'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">External Judge</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5 truncate">
                  {judgeConfig.provider === 'gemini'
                    ? 'gemini-4-hydrogen'
                    : judgeConfig.openaiModel || 'Not specified'}
                </div>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={onStartRun}
                disabled={enabledCases.length === 0}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                <Play className="w-4 h-4" />
                Run Evaluation ({enabledCases.length} cases)
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
