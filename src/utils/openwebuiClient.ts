import type {
  JudgeConfig,
  JudgeScore,
  ModelSettings,
  OpenWebUIConfig,
  StreamTelemetry,
  TestCase,
} from '../types/ambs';
import { buildStreamTelemetry, clamp } from './telemetry';

export interface DiscoveredModel {
  id: string;
  name: string;
}

function parseBrowserJudgeJson(rawText: string): JudgeScore {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const withoutFences = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const match = withoutFences.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('Judge did not return valid JSON.');
  }
  const obj = JSON.parse(match[0]) as Record<string, unknown>;
  const clampInt = (v: unknown) =>
    Number.isFinite(Number(v)) ? clamp(Math.round(Number(v)), 0, 100) : 0;

  return {
    accuracy_score: clampInt(obj.accuracy_score),
    factuality: clampInt(obj.factuality),
    completeness: clampInt(obj.completeness),
    instruction_following: clampInt(obj.instruction_following),
    reason:
      typeof obj.reason === 'string' && obj.reason.trim()
        ? obj.reason.trim()
        : 'No justification provided by judge.',
  };
}

export async function fetchOpenWebUIModels(config: OpenWebUIConfig): Promise<DiscoveredModel[]> {
  const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase) {
    throw new Error('Enter an Open WebUI Base URL first.');
  }

  if (config.transport === 'proxy') {
    const resp = await fetch('/api/openwebui/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: cleanBase, apiKey: config.apiKey }),
    });
    const data = (await resp.json()) as { models?: DiscoveredModel[]; error?: string };
    if (!resp.ok) {
      throw new Error(data.error || `Failed to fetch models (${resp.status})`);
    }
    return data.models ?? [];
  }

  const headers: Record<string, string> = {};
  if (config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }

  const urls = [`${cleanBase}/api/models`, `${cleanBase}/v1/models`];
  let lastErr = 'Unable to reach Open WebUI from the browser.';
  for (const url of urls) {
    try {
      const resp = await fetch(url, { headers });
      if (resp.ok) {
        const data = (await resp.json()) as {
          data?: Array<{ id?: string; name?: string }>;
          models?: Array<{ id?: string; name?: string; model?: string }>;
        };
        const raw = Array.isArray(data.data)
          ? data.data
          : Array.isArray(data.models)
            ? data.models
            : [];
        return raw
          .map((m) => ({
            id: m.id ?? (m as { model?: string }).model ?? m.name ?? '',
            name: m.name ?? m.id ?? '',
          }))
          .filter((m) => m.id.length > 0);
      }
      lastErr = `Open WebUI returned HTTP ${resp.status}`;
      if (resp.status !== 404) break;
    } catch (err) {
      lastErr =
        err instanceof Error
          ? `${err.message} (Verify CORS on Open WebUI or switch Transport to Server Proxy for public URLs)`
          : lastErr;
    }
  }
  throw new Error(lastErr);
}

export async function streamOpenWebUICase(params: {
  config: OpenWebUIConfig;
  settings: ModelSettings;
  testCase: TestCase;
  signal: AbortSignal;
  onToken: (accumulatedText: string, liveTelemetry: StreamTelemetry) => void;
}): Promise<{ output: string; telemetry: StreamTelemetry }> {
  const { config, settings, testCase, signal, onToken } = params;
  const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');

  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (settings.system_prompt.trim()) {
    messages.push({ role: 'system', content: settings.system_prompt.trim() });
  }
  messages.push({ role: 'user', content: testCase.prompt });

  const payload: Record<string, unknown> = {
    model: config.model.trim(),
    messages,
    stream: true,
    stream_options: { include_usage: true },
    temperature: settings.temperature,
    top_p: settings.top_p,
    max_tokens: settings.max_tokens,
    ...(settings.seed !== null ? { seed: settings.seed } : {}),
    options: {
      temperature: settings.temperature,
      top_p: settings.top_p,
      top_k: settings.top_k,
      num_ctx: settings.num_ctx,
      repeat_penalty: settings.repeat_penalty,
      num_predict: settings.max_tokens,
      ...(settings.seed !== null ? { seed: settings.seed } : {}),
    },
  };

  const startTimeMs = performance.now();
  let response: Response;

  if (config.transport === 'proxy') {
    response = await fetch('/api/openwebui/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: cleanBase,
        apiKey: config.apiKey,
        payload,
      }),
      signal,
    });
  } else {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey.trim()) {
      headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
    }
    const endpoint = cleanBase.endsWith('/chat/completions')
      ? cleanBase
      : `${cleanBase}/api/chat/completions`;
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  }

  if (!response.ok) {
    let errMsg = `HTTP ${response.status} ${response.statusText}`;
    try {
      const errJson = (await response.json()) as { error?: string; detail?: string };
      errMsg = errJson.error || errJson.detail || errMsg;
    } catch {
      // ignore json parse failure
    }
    throw new Error(errMsg);
  }

  const promptText = `${settings.system_prompt}\n${testCase.prompt}`;
  const contentType = response.headers.get('content-type') || '';

  // Non-streaming JSON fallback guard
  if (contentType.includes('application/json')) {
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string; tool_calls?: unknown[] }; finish_reason?: string }>;
      usage?: { completion_tokens?: number; prompt_tokens?: number; total_tokens?: number };
    };
    const endTimeMs = performance.now();
    const output = data.choices?.[0]?.message?.content ?? '';
    const toolCalls = data.choices?.[0]?.message?.tool_calls?.length ?? 0;
    const finishReason = data.choices?.[0]?.finish_reason ?? null;
    const telemetry = buildStreamTelemetry({
      startTimeMs,
      firstTokenTimeMs: null,
      endTimeMs,
      chunkTimestampsMs: [],
      outputText: output,
      promptText,
      reportedCompletionTokens: data.usage?.completion_tokens,
      reportedPromptTokens: data.usage?.prompt_tokens,
      reportedTotalTokens: data.usage?.total_tokens,
      toolCalls,
      finishReason,
    });
    onToken(output, telemetry);
    return { output, telemetry };
  }

  if (!response.body) {
    throw new Error('Response body stream was empty.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let outputText = '';
  let firstTokenTimeMs: number | null = null;
  const chunkTimestampsMs: number[] = [];
  let reportedCompletionTokens: number | undefined;
  let reportedPromptTokens: number | undefined;
  let reportedTotalTokens: number | undefined;
  let toolCalls = 0;
  let finishReason: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (dataStr === '[DONE]') continue;

      try {
        const parsed = JSON.parse(dataStr) as {
          choices?: Array<{
            delta?: { content?: string; tool_calls?: unknown[] };
            text?: string;
            finish_reason?: string | null;
          }>;
          usage?: {
            completion_tokens?: number;
            prompt_tokens?: number;
            total_tokens?: number;
          };
        };

        if (parsed.usage) {
          if (typeof parsed.usage.completion_tokens === 'number') {
            reportedCompletionTokens = parsed.usage.completion_tokens;
          }
          if (typeof parsed.usage.prompt_tokens === 'number') {
            reportedPromptTokens = parsed.usage.prompt_tokens;
          }
          if (typeof parsed.usage.total_tokens === 'number') {
            reportedTotalTokens = parsed.usage.total_tokens;
          }
        }

        const choice = parsed.choices?.[0];
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
        if (Array.isArray(choice?.delta?.tool_calls)) {
          toolCalls += choice.delta.tool_calls.length;
        }

        const delta = choice?.delta?.content ?? choice?.text ?? '';
        if (delta.length > 0) {
          const now = performance.now();
          if (firstTokenTimeMs === null) {
            firstTokenTimeMs = now;
          }
          chunkTimestampsMs.push(now);
          outputText += delta;
          onToken(
            outputText,
            buildStreamTelemetry({
              startTimeMs,
              firstTokenTimeMs,
              endTimeMs: now,
              chunkTimestampsMs,
              outputText,
              promptText,
              reportedCompletionTokens,
              reportedPromptTokens,
              reportedTotalTokens,
              toolCalls,
              finishReason,
            }),
          );
        }
      } catch {
        // Ignore malformed partial SSE line
      }
    }
  }

  const endTimeMs = performance.now();
  const finalTelemetry = buildStreamTelemetry({
    startTimeMs,
    firstTokenTimeMs,
    endTimeMs,
    chunkTimestampsMs,
    outputText,
    promptText,
    reportedCompletionTokens,
    reportedPromptTokens,
    reportedTotalTokens,
    toolCalls,
    finishReason,
  });

  return { output: outputText, telemetry: finalTelemetry };
}

export async function scoreWithJudge(params: {
  judgeConfig: JudgeConfig;
  testCase: TestCase;
  modelOutput: string;
}): Promise<JudgeScore> {
  const { judgeConfig, testCase, modelOutput } = params;

  const body = {
    prompt: testCase.prompt,
    expectedCriteria: testCase.expectedCriteria,
    referenceAnswer: testCase.referenceAnswer,
    modelOutput,
  };

  if (judgeConfig.provider === 'gemini') {
    const resp = await fetch('/api/judge/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await resp.json()) as JudgeScore & { error?: string };
    if (!resp.ok) {
      throw new Error(data.error || `Gemini judge failed (${resp.status})`);
    }
    return data;
  }

  if (judgeConfig.openaiBrowserDirect) {
    const cleanBase = judgeConfig.openaiBaseUrl.trim().replace(/\/+$/, '');
    const endpoint = cleanBase.endsWith('/chat/completions')
      ? cleanBase
      : cleanBase.endsWith('/v1')
        ? `${cleanBase}/chat/completions`
        : `${cleanBase}/v1/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (judgeConfig.openaiApiKey.trim()) {
      headers['Authorization'] = `Bearer ${judgeConfig.openaiApiKey.trim()}`;
    }

    const systemRubric = `You are an impartial evaluator. Given a user PROMPT and a model RESPONSE, score the response's ACCURACY only. Do NOT consider speed, cost, or style.
Return a strict JSON object with fields: accuracy_score (0-100 int), factuality (0-100 int), completeness (0-100 int), instruction_following (0-100 int), reason (one-sentence string).
Weighted roughly 50% factuality, 25% completeness, 25% instruction_following. Return ONLY JSON.`;

    const userMsg = `PROMPT\n------\n${testCase.prompt}\n\nRUBRIC CRITERIA\n---------------\n${testCase.expectedCriteria}\n\nRESPONSE\n--------\n${modelOutput || '(empty)'}`;

    let lastErr = 'Judge request failed.';
    for (let attempt = 0; attempt < 2; attempt++) {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: judgeConfig.openaiModel,
          temperature: 0.0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemRubric },
            { role: 'user', content: userMsg },
          ],
        }),
      });
      if (!resp.ok) {
        lastErr = `Judge endpoint returned HTTP ${resp.status}`;
        if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
          throw new Error(lastErr);
        }
        continue;
      }
      const raw = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      try {
        return parseBrowserJudgeJson(raw.choices?.[0]?.message?.content ?? '');
      } catch (err) {
        lastErr = err instanceof Error ? err.message : 'Malformed judge JSON';
      }
    }
    throw new Error(lastErr);
  }

  const resp = await fetch('/api/judge/openai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...body,
      judgeBaseUrl: judgeConfig.openaiBaseUrl,
      judgeApiKey: judgeConfig.openaiApiKey,
      judgeModel: judgeConfig.openaiModel,
    }),
  });
  const data = (await resp.json()) as JudgeScore & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `OpenAI-compatible judge failed (${resp.status})`);
  }
  return data;
}
