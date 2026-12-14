import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '2mb' }));

function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL must start with http:// or https://');
  }
  return trimmed;
}

function buildAuthHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey && apiKey.trim().length > 0) {
    headers['Authorization'] = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

function clampScore(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

interface ParsedJudgeResponse {
  accuracy_score: number;
  factuality: number;
  completeness: number;
  instruction_following: number;
  reason: string;
}

function parseJudgeJson(rawText: string): ParsedJudgeResponse {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const withoutFences = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const match = withoutFences.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('Judge response did not contain a valid JSON object.');
  }
  const obj = JSON.parse(match[0]) as Record<string, unknown>;
  return {
    accuracy_score: clampScore(obj.accuracy_score),
    factuality: clampScore(obj.factuality),
    completeness: clampScore(obj.completeness),
    instruction_following: clampScore(obj.instruction_following),
    reason: typeof obj.reason === 'string' && obj.reason.trim()
      ? obj.reason.trim()
      : 'No justification provided by judge.',
  };
}

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
  });
});

app.post('/api/openwebui/models', async (req: Request, res: Response) => {
  try {
    const { baseUrl, apiKey } = req.body as { baseUrl?: string; apiKey?: string };
    if (!baseUrl) {
      res.status(400).json({ error: 'Open WebUI Base URL is required.' });
      return;
    }

    const cleanBase = normalizeHttpUrl(baseUrl);
    const headers = buildAuthHeaders(apiKey);
    const candidates = [`${cleanBase}/api/models`, `${cleanBase}/v1/models`];

    let lastStatus = 502;
    let lastError = 'Unable to reach Open WebUI models endpoint.';

    for (const url of candidates) {
      try {
        const upstream = await fetch(url, { method: 'GET', headers });
        if (upstream.ok) {
          const data = (await upstream.json()) as {
            data?: Array<{ id?: string; name?: string }>;
            models?: Array<{ id?: string; name?: string; model?: string }>;
          };
          const rawList = Array.isArray(data.data)
            ? data.data
            : Array.isArray(data.models)
              ? data.models
              : [];
          const models = rawList
            .map((m) => ({
              id: m.id ?? (m as { model?: string }).model ?? m.name ?? '',
              name: m.name ?? m.id ?? '',
            }))
            .filter((m) => m.id.length > 0);
          res.json({ models, endpoint: url });
          return;
        }
        lastStatus = upstream.status;
        lastError = `Open WebUI responded with ${upstream.status} ${upstream.statusText}`;
        if (upstream.status !== 404) {
          break;
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Network error connecting to Open WebUI';
      }
    }

    res.status(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502).json({
      error: lastError,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid request',
    });
  }
});

app.post('/api/openwebui/stream', async (req: Request, res: Response) => {
  const abortController = new AbortController();
  req.on('close', () => {
    abortController.abort();
  });

  try {
    const { baseUrl, apiKey, payload } = req.body as {
      baseUrl?: string;
      apiKey?: string;
      payload?: Record<string, unknown>;
    };

    if (!baseUrl || !payload) {
      res.status(400).json({ error: 'baseUrl and payload are required.' });
      return;
    }

    const cleanBase = normalizeHttpUrl(baseUrl);
    const headers = buildAuthHeaders(apiKey);
    const endpoints = cleanBase.endsWith('/chat/completions')
      ? [cleanBase]
      : [`${cleanBase}/api/chat/completions`, `${cleanBase}/v1/chat/completions`];

    let upstreamResponse: globalThis.Response | null = null;
    let lastStatus = 502;
    let lastErrorText = 'Unable to connect to Open WebUI completions endpoint.';

    for (const url of endpoints) {
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...payload, stream: true }),
          signal: abortController.signal,
        });
        if (resp.ok && resp.body) {
          upstreamResponse = resp;
          break;
        }
        lastStatus = resp.status;
        const text = await resp.text().catch(() => resp.statusText);
        lastErrorText = text || `HTTP ${resp.status} ${resp.statusText}`;
        if (resp.status !== 404) {
          break;
        }
      } catch (err) {
        if (abortController.signal.aborted) return;
        lastErrorText = err instanceof Error ? err.message : 'Connection failed';
      }
    }

    if (!upstreamResponse || !upstreamResponse.body) {
      res.status(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502).json({
        error: lastErrorText,
      });
      return;
    }

    const contentType = upstreamResponse.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const jsonText = await upstreamResponse.text();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(jsonText);
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const reader = upstreamResponse.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          res.write(Buffer.from(value));
        }
      }
      res.end();
    } catch (streamErr) {
      if (!abortController.signal.aborted) {
        console.error('Stream proxy error:', streamErr);
      }
      res.end();
    }
  } catch (err) {
    if (!res.headersSent) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid stream request',
      });
    } else {
      res.end();
    }
  }
});

interface JudgeRequestBody {
  prompt: string;
  expectedCriteria?: string;
  referenceAnswer?: string;
  modelOutput: string;
}

const JUDGE_SYSTEM_PROMPT = `You are an impartial evaluator. Given a user PROMPT and a model RESPONSE, score the response's ACCURACY only. Do NOT consider speed, cost, or style.

Return a strict JSON object with these fields:
  accuracy_score        int  0-100   overall accuracy (composite)
  factuality            int  0-100   are claims true / verifiable
  completeness          int  0-100   does it answer the whole prompt
  instruction_following int  0-100   does it follow explicit constraints
  reason                str          one-sentence justification

The composite accuracy_score should be your honest overall judgment, weighted roughly 50% factuality, 25% completeness, 25% instruction_following.
Return ONLY the JSON object. No prose, no markdown fences.`;

function buildJudgeUserMessage(body: JudgeRequestBody): string {
  const parts = [
    'PROMPT',
    '------',
    body.prompt,
  ];
  if (body.expectedCriteria) {
    parts.push('', 'RUBRIC CRITERIA', '---------------', body.expectedCriteria);
  }
  if (body.referenceAnswer) {
    parts.push('', 'REFERENCE ANSWER', '----------------', body.referenceAnswer);
  }
  parts.push('', 'RESPONSE', '--------', body.modelOutput || '(empty response)');
  return parts.join('\n');
}

app.post('/api/judge/gemini', async (req: Request, res: Response) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets or use an OpenAI-compatible External Judge.',
      });
      return;
    }

    const body = req.body as JudgeRequestBody;
    if (!body?.prompt || body.modelOutput === undefined) {
      res.status(400).json({ error: 'prompt and modelOutput are required.' });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const userMsg = buildJudgeUserMessage(body);
    let lastErr: unknown = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: userMsg,
          config: {
            systemInstruction: JUDGE_SYSTEM_PROMPT,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                accuracy_score: { type: Type.INTEGER },
                factuality: { type: Type.INTEGER },
                completeness: { type: Type.INTEGER },
                instruction_following: { type: Type.INTEGER },
                reason: { type: Type.STRING },
              },
              required: [
                'accuracy_score',
                'factuality',
                'completeness',
                'instruction_following',
                'reason',
              ],
            },
          },
        });

        const parsed = parseJudgeJson(response.text ?? '');
        res.json(parsed);
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('401') || msg.includes('403') || msg.includes('404')) {
          break;
        }
      }
    }

    throw lastErr;
  } catch (err) {
    console.error('Gemini judge error:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gemini judge evaluation failed.',
    });
  }
});

app.post('/api/judge/openai', async (req: Request, res: Response) => {
  try {
    const body = req.body as JudgeRequestBody & {
      judgeBaseUrl?: string;
      judgeApiKey?: string;
      judgeModel?: string;
    };

    if (!body.judgeBaseUrl || !body.judgeModel) {
      res.status(400).json({ error: 'judgeBaseUrl and judgeModel are required.' });
      return;
    }

    const cleanBase = normalizeHttpUrl(body.judgeBaseUrl);
    const headers = buildAuthHeaders(body.judgeApiKey);
    const endpoint = cleanBase.endsWith('/chat/completions')
      ? cleanBase
      : cleanBase.endsWith('/v1')
        ? `${cleanBase}/chat/completions`
        : `${cleanBase}/v1/chat/completions`;

    const userMsg = buildJudgeUserMessage(body);
    let lastStatus = 502;
    let lastErr = 'External judge request failed.';

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const upstream = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: body.judgeModel,
            temperature: 0.0,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: JUDGE_SYSTEM_PROMPT },
              {
                role: 'user',
                content:
                  attempt === 0
                    ? userMsg
                    : `${userMsg}\n\nIMPORTANT: Return ONLY raw JSON with keys accuracy_score, factuality, completeness, instruction_following, reason.`,
              },
            ],
          }),
        });

        if (!upstream.ok) {
          lastStatus = upstream.status;
          lastErr = (await upstream.text().catch(() => upstream.statusText)) || `HTTP ${upstream.status}`;
          // Do not retry auth or not-found errors
          if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404) {
            break;
          }
          continue;
        }

        const data = (await upstream.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content ?? '';
        const parsed = parseJudgeJson(content);
        res.json(parsed);
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : 'Malformed judge response';
      }
    }

    res.status(lastStatus >= 400 && lastStatus < 600 ? lastStatus : 502).json({ error: lastErr });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'External judge request failed.',
    });
  }
});

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`ambs server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
