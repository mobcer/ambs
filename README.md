# ambs (v1.1)

Evaluate any model + settings combination in Open WebUI by scoring **accuracy** (external judge LLM) and **performance** (local stream telemetry), then rendering a verdict on whether that setup is worth using.

- **Version:** 1.1 (Hardened Specification)
- **Date:** 2026-12-14
- **Delivery:** 2 Open WebUI Python functions (`Filter AMBS` + `Action AMBS`)

---

## 1. Component Architecture

Open WebUI has no single plugin class that provides both stream lifecycle hooks (required for timing, chunk counting, and token usage) and a per-message UI button. AMBS splits cleanly into two cooperating functions inside the Open WebUI backend:

1. **`Filter AMBS` (Silent Tracker)**
   - Hooks: `inlet()`, `stream()`, `outlet()`
   - Captures request metadata, generation settings (`temperature`, `top_p`, `top_k`, `num_ctx`, `max_tokens`, `repeat_penalty`, `seed`), multi-turn context, `perf_counter()` timing, chunk counts, tool calls, and token usage.
   - Writes an atomic snapshot JSON file to `/tmp/ambs/{message_id}.json`.
2. **`Action AMBS` (On-Demand Scoring & Verdict Card)**
   - Hook: `action()` (triggered by clicking the **AMBS** button under an assistant message)
   - Reads the snapshot, emits live status via `__event_emitter__`, calls the external Judge LLM asynchronously using `httpx.AsyncClient`, computes `P`, `C`, `E`, `A`, and `V`, caches the judge result in the snapshot, and renders the Result Card embed.

---

## 2. End-to-End Flow

1. User sends a prompt in Open WebUI.
2. `Filter AMBS` runs `inlet(body, __metadata__, __model__, __user__)`:
   - Records `inlet_at = time.perf_counter()`.
   - Sweeps expired entries (`> 300s`) from the in-memory `state` dict.
   - Extracts `model_id`, `model_name`, generation `settings`, and recent turn context (`context_messages`).
   - Attaches `_ambs_rid` to `body["metadata"]`.
3. As Open WebUI streams chunks, `Filter AMBS` runs `stream(event, __metadata__)`:
   - Records `first_token_at = time.perf_counter()` on the first chunk (`streaming = True`).
   - Increments `chunks` and `content_chunks`, counts `delta.tool_calls`, and captures `usage` and `finish_reason`.
4. When the response finishes, `Filter AMBS` runs `outlet(body, __metadata__, __user__)`:
   - Computes `ttft_ms` and `total_ms` using `perf_counter()` (if non-streaming, `ttft_ms = total_ms`, `streaming = False`).
   - Falls back to character-based token estimation (`~len(text) / 4`) if upstream omits `usage`, setting `usage_estimated: true`.
   - Writes `/tmp/ambs/{sanitized_message_id}.json` atomically (`write .tmp` → `os.replace()`), and cleans up snapshots older than `snapshot_ttl_seconds`.
5. User clicks the **AMBS** button under the message.
6. `Action AMBS` runs `async def action(__message__, __user__, __event_emitter__)`:
   - Reads `/tmp/ambs/{message_id}.json` (if missing, shows `"No AMBS telemetry snapshot found for this message"`).
   - Uses cached judge result if already scored with the same `judge_model`; otherwise emits `"Scoring accuracy with Judge LLM..."` and calls `{judge_api_url}/chat/completions` via `httpx.AsyncClient`.
   - Parses JSON (stripping `<think>...</think>` and markdown fences; retries once on malformed JSON or HTTP `429`/`5xx`, never on `401`/`403`/`404`).
   - Computes `P`, `C`, `E`, `A`, and `V`, caches the judge output in the snapshot, and renders the Result Card.

---

## 3. Snapshot Contract (Filter → Action Handoff)

Stored at `/tmp/ambs/{message_id}.json` (retained until `snapshot_ttl_seconds`):

```json
{
  "schema_version": 2,
  "captured_at": 1731234567.89,
  "message_id": "abc123",
  "chat_id": "chat-789",
  "model_id": "qwen2.5:14b-instruct",
  "model_name": "Qwen 2.5 14B",
  "settings": {
    "temperature": 0.4,
    "top_p": 0.9,
    "top_k": 40,
    "num_ctx": 8192,
    "max_tokens": 1024,
    "repeat_penalty": 1.1,
    "seed": 42
  },
  "context_messages": [
    { "role": "user", "content": "…" }
  ],
  "user_prompt": "…original user text…",
  "assistant_text": "…full model response…",
  "timing": {
    "ttft_ms": 412,
    "total_ms": 6210,
    "decode_ms": 5798,
    "decode_tps": 112.9
  },
  "stream": {
    "streaming": true,
    "chunks": 188,
    "content_chunks": 171,
    "finish_reason": "stop"
  },
  "usage": {
    "prompt_tokens": 214,
    "completion_tokens": 655,
    "total_tokens": 869,
    "usage_estimated": false
  },
  "tools": {
    "tool_calls": 0
  },
  "cached_judge": null
}
```

---

## 4. Judge Prompt Contract

The external Judge LLM evaluates **accuracy only** (never speed or token cost):

```text
You are an impartial evaluator. Given a user PROMPT (and optional recent conversation context) and a model RESPONSE,
score the response's ACCURACY only. Do NOT consider speed, cost, or style.

Return a strict JSON object with these fields:
  accuracy_score        int  0-100   overall accuracy (composite)
  factuality            int  0-100   are claims true / verifiable
  completeness          int  0-100   does it answer the whole prompt
  instruction_following int  0-100   does it follow explicit constraints
  task_complexity       str          "simple", "standard", or "complex"
  reason                str          one-sentence justification

The composite accuracy_score should reflect ~50% factuality, 25% completeness, 25% instruction_following.
Return ONLY the JSON object. No prose, no markdown fences.
```

---

## 5. Scoring Formulas (Proposal 3: Fair Workload-Adjusted Scoring)

When `adaptive_fair_scoring` is enabled (default), AMBS classifies each request into `simple` (`Quick Q&A`), `standard` (`Standard Task`), or `complex` (`Deep / Tool-Assisted`, promoted automatically when KB/RAG context, web search, tools, or `<think>` reasoning are detected):

### Speed Score `P` (0–100)
```text
expected_prep_s  = base_prep(tier) + kb_allowance(prompt_tokens) + tool_allowance + thinking_allowance
expected_total_s = expected_prep_s + max(0.5, completion_tokens / 35)
speed_ratio      = expected_total_s / max(0.25, total_s)

S_ratio = 75 + 25 * clamp((speed_ratio - 1) / 0.45, 0, 1)   (if speed_ratio >= 1; else 75 * speed_ratio)
S_tps   = clamp((decode_tps / 45) * 100, 0, 100)
P       = clamp(0.65 * S_ratio + 0.35 * S_tps, 0, 100)       // no penalty for tool calls
```

### Cost `C`, Conciseness `E`, Accuracy `A`, and Adaptive Verdict `V` (0–100)
```text
effective_tokens = completion_tokens + 0.25 * min(prompt_tokens, 1200)
effective_ref    = cost_reference_tokens * {simple: 0.45, standard: 1.0, complex: 2.2}
C                = clamp(100 * effective_tokens / (2 * effective_ref), 0, 100)
E                = clamp(100 - C, 0, 100)
A                = clamp(judge.accuracy_score, 0, 100)

Weights:
  Quick Q&A (simple):              wA=0.45, wP=0.40, wE=0.15
  Standard Task:                   uses configured Valves (default 0.55 / 0.30 / 0.15)
  Deep / Tool-Assisted (complex):  wA=0.75, wP=0.15, wE=0.10

V = wA * A + wP * P + wE * E
```

**Hard Accuracy Gate:**

```text
if A < min_accuracy_floor (default 50):   -> NOT WORTH USING
elif V >= threshold_worth (default 75):   -> WORTH USING
elif V >= threshold_marginal (default 50):-> MARGINAL
else:                                     -> NOT WORTH USING
```

---

## 6. Simplified Valves Configuration

### `Filter AMBS`
| Valve | Default | Purpose |
|---|---|---|
| `enabled` | `true` | Master switch |
| `priority` | `100` | Filter ordering |
| `snapshot_dir` | `/tmp/ambs` | Snapshot JSON directory |
| `snapshot_ttl_seconds` | `86400` | Retention window before cleanup |
| `debug` | `false` | Verbose non-secret logging |

### `Action AMBS`
| Valve | Default | Purpose |
|---|---|---|
| `judge_api_url` | `https://api.openai.com/v1` | OpenAI-compatible Judge base URL |
| `judge_api_key` | *(empty)* | Bearer token (never logged) |
| `judge_model` | `gpt-4o-mini` | Primary Judge model ID |
| `fallback_judge_models` | *(empty)* | Comma-separated backup Judge models on `429`/`5xx` |
| `reasoning_effort` | *(empty)* | Optional reasoning effort for thinking models |
| `judge_timeout_seconds` | `60` | Async HTTP timeout |
| `proxy_url` | *(empty)* | Optional SOCKS5 / HTTP proxy (`socks5h://127.0.0.1:10808`) |
| `enable_web_search` | `false` | Live web search context via `ddgs` or Groq `browser_search` |
| `adaptive_fair_scoring` | `true` | Proposal 3 workload-adjusted speed, budget & verdict weights |
| `w_accuracy` | `0.55` | Standard task accuracy weight |
| `w_performance` | `0.30` | Standard task speed weight |
| `w_efficiency` | `0.15` | Standard task conciseness weight |
| `cost_reference_tokens` | `2000` | Base token budget for Standard tasks |
| `min_accuracy_floor` | `50` | Minimum `A` required to pass gate |
| `threshold_worth` | `75` | Minimum `V` for `WORTH USING` |
| `threshold_marginal` | `50` | Minimum `V` for `MARGINAL` |

---

## 7. Result Card Layout (Embed)

```text
┌────────────────────────────────────────────────────────────────────┐
│  AMBS  ·  Qwen 2.5 14B  (temp=0.4 · top_p=0.9 · ctx=8192)          │
├────────────────────────────────────────────────────────────────────┤
│  Verdict:  WORTH USING                             Score: 80.7/100 │
├────────────────────────────────────────────────────────────────────┤
│  Accuracy     82  ████████████████░░░░                             │
│    factuality 85 · completeness 75 · instruction 90                │
│    "Correct facts, but omitted one requested detail."              │
│                                                                    │
│  Performance  80  ████████████████░░░░                             │
│    TTFT 412ms · decode 112.9 tok/s · 188 chunks (30/s)             │
│    0 tool calls · streaming                                        │
│                                                                    │
│  Efficiency   78  ███████████████░░░░░   (Cost C = 22)             │
│    869 tokens @ 2000-token reference                               │
├────────────────────────────────────────────────────────────────────┤
│  V = 0.55·82 + 0.30·80 + 0.15·78 = 80.7                            │
└────────────────────────────────────────────────────────────────────┘
```
