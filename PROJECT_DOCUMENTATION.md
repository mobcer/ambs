# AMBS — Project Documentation (v1.1)

Evaluate any model + settings combination in Open WebUI by scoring **accuracy** (external judge LLM) and **performance** (local stream telemetry), then rendering a verdict on whether that setup is worth using.

- **Version:** 1.1 (Hardened Specification)
- **Date:** 2026-12-14
- **Delivery:** 2 Open WebUI Python functions (`Filter AMBS` + `Action AMBS`) + Companion Evaluation Workbench

---

## 1. Component Architecture

Open WebUI has no single plugin class that provides both stream lifecycle hooks (required for timing, chunk counting, and token usage) and a per-message UI button. AMBS splits cleanly into two cooperating functions inside the Open WebUI backend:

1. **`Filter AMBS` (Silent Tracker)**
   - Hooks: `inlet()`, `stream()`, `outlet()`
   - Captures request metadata, generation settings, multi-turn context, `perf_counter()` timing, chunk counts, tool calls, and token usage.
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
   - Extracts `model_id`, `model_name`, generation `settings` (`temperature`, `top_p`, `top_k`, `num_ctx`, `max_tokens`, `repeat_penalty`, `seed`), and recent turn context (`context_messages`).
   - Attaches `_ambs_rid` to `body["metadata"]`.
3. As Open WebUI streams chunks, `Filter AMBS` runs `stream(event, __metadata__)`:
   - Records `first_token_at = time.perf_counter()` on the first chunk.
   - Increments `chunks` and `content_chunks`.
   - Counts `delta.tool_calls` if present.
   - Captures `usage` and `finish_reason` when emitted.
4. When the response finishes, `Filter AMBS` runs `outlet(body, __metadata__, __user__)`:
   - Computes `ttft_ms` and `total_ms` using `perf_counter()` (with safe fallback when `stream=False` so `ttft_ms = total_ms`).
   - Falls back to character-based token estimation (`~len(text) / 4`) if upstream omits `usage`, setting `usage_estimated: true`.
   - Writes `/tmp/ambs/{sanitized_message_id}.json` atomically (`write .tmp` → `os.replace()`).
5. User clicks the **AMBS** button under the message.
6. `Action AMBS` runs `async def action(__message__, __user__, __event_emitter__)`:
   - Reads `/tmp/ambs/{message_id}.json`. If missing, shows a clear `"No AMBS telemetry snapshot found for this message"` notice.
   - Checks if a cached judge result exists for the current `judge_model`; if not, emits `"Scoring accuracy with Judge LLM..."` and sends an async `POST` via `httpx.AsyncClient` to `{judge_api_url}/chat/completions`.
   - Parses JSON (stripping `<think>...</think>` and markdown code fences; retries once on malformed JSON or HTTP 429/5xx, never on 401/403/404).
   - Computes `P`, `C`, `E`, `A`, and `V`, saves cached judgment back to the snapshot, and renders the Result Card.

---

## 3. Filter Lifecycle Details

### `inlet()`
- `rid`: `{chat_id}:{message_id}` (fallback: hash of `model_id` + last user message).
- Periodic sweep: delete any `state[k]` older than `300s` so aborted or errored streams never leak memory.
- Settings capture: extract from `body` and `body.get("options", {})`:
  - `temperature`, `top_p`, `top_k`, `num_ctx`, `max_tokens` / `num_predict`, `repeat_penalty`, `seed`, `system_prompt_chars`.
- Context capture: keep the last 4 messages (capped at ~4,000 chars total) so follow-up prompts (*"make it shorter"*, *"fix step 2"*) are judged fairly with context.

### `stream()`
- `chunks += 1`
- If `first_token_at is None`: `first_token_at = time.perf_counter()`
- `streaming = True`
- Track `content_chunks`, `tool_calls`, `usage`, and `finish_reason`.

### `outlet()`
- `now = time.perf_counter()`
- `total_ms = max(1.0, (now - inlet_at) * 1000.0)`
- If `first_token_at is None` (non-streaming response): `ttft_ms = total_ms`, `streaming = False`.
- Else: `ttft_ms = max(1.0, (first_token_at - inlet_at) * 1000.0)`, `streaming = True`.
- If `usage.total_tokens == 0`:
  - Estimate `prompt_tokens` from prompt text and `completion_tokens` from `assistant_text` (`max(1, round(len(text) / 4))`), and set `usage_estimated = True`.
- Sanitize `message_id` (`re.sub(r"[^a-zA-Z0-9_-]", "", message_id)`).
- Write atomically to `{snapshot_dir}/{message_id}.json.tmp` and `os.replace()`.
- Clean up expired snapshot files older than `snapshot_ttl_seconds`.

---

## 4. Snapshot Contract (Filter → Action Handoff)

Stored at `/tmp/ambs/{message_id}.json` (configurable `snapshot_dir`, kept until `snapshot_ttl_seconds` so users can inspect or re-score with updated weights).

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

## 5. Judge Prompt Contract

The external Judge LLM evaluates **accuracy only** (never speed or token cost).

### System Prompt (Rubric)
```text
You are an impartial evaluator. Given a user PROMPT (and optional recent conversation context) and a model RESPONSE,
score the response's ACCURACY only. Do NOT consider speed, cost, or style.

Return a strict JSON object with these fields:
  accuracy_score        int  0-100   overall accuracy (composite)
  factuality            int  0-100   are claims true / verifiable
  completeness          int  0-100   does it answer the whole prompt
  instruction_following int  0-100   does it follow explicit constraints
  reason                str          one-sentence justification

The composite accuracy_score should reflect ~50% factuality, 25% completeness, 25% instruction_following.
Return ONLY the JSON object. No prose, no markdown fences.
```

### Parsing & Retry Rules
- Strip `<think>...</think>` tags and markdown fences (` ```json ... ``` `) before extracting the JSON object `{...}`.
- Clamp all integer scores to `[0, 100]`.
- Retry **once** on malformed JSON or transient HTTP `429` / `5xx`. Never retry on `401`, `403`, or `404`.
- Cache the parsed judgment in `snapshot["cached_judge"]` keyed by `judge_model` so accidental double-clicks do not incur duplicate judge calls.

---

## 6. Scoring Formulas (True 0–100 Scale)

### 6.1 Performance Score `P` (0–100)
Performance measures **responsiveness and generation speed only**—it does not penalize long, thorough answers for spending tokens.

```text
decode_ms  = max(1, total_ms - ttft_ms)
decode_tps = completion_tokens / (decode_ms / 1000)   (if streaming; else completion_tokens / (total_ms / 1000))
chunk_tps  = chunks / (total_ms / 1000)

S_ttft   = clamp(100 - ttft_ms / 50, 0, 100)          // 0 ms -> 100 pts, 5000 ms -> 0 pts
S_tps    = clamp((decode_tps / 50) * 100, 0, 100)     // 50 tok/s -> 100 pts
S_chunks = clamp(chunk_tps * 2, 0, 100)               // 50 chunks/s -> 100 pts (falls back to S_tps if non-streaming)

tool_penalty = min(20, tool_calls * 5)                // -5 per tool call, max -20

P = clamp(0.40 * S_ttft + 0.45 * S_tps + 0.15 * S_chunks - tool_penalty, 0, 100)
```

### 6.2 Cost `C` and Efficiency `E` (0–100)
Token quantity is accounted for **once** via Cost `C`, then inverted into Efficiency `E` so higher is always better on a 0–100 scale:

```text
C = clamp(100 * total_tokens / (2 * cost_reference_tokens), 0, 100)
E = clamp(100 - C, 0, 100)
```

Default `cost_reference_tokens = 2000` (at 2,000 total tokens, `C = 50` and `E = 50`).

### 6.3 Accuracy Score `A` (0–100)
`A = clamp(judge.accuracy_score, 0, 100)`

### 6.4 Verdict Score `V` (0–100) & Accuracy Gate
Weights are normalized (`wA + wP + wE = 1.0`, defaults `wA = 0.55`, `wP = 0.30`, `wE = 0.15`) so `V` strictly spans `0–100`:

```text
V = (wA * A + wP * P + wE * E) / (wA + wP + wE)
```

**Hard Accuracy Gate:** A fast wrong answer is never worth using.

```text
if A < min_accuracy_floor (default 50):
    verdict = "NOT WORTH USING"
elif V >= threshold_worth (default 75):
    verdict = "WORTH USING"
elif V >= threshold_marginal (default 50):
    verdict = "MARGINAL"
else:
    verdict = "NOT WORTH USING"
```

---

## 7. Simplified Valves Configuration

### `Filter AMBS` — Valves
| Valve | Default | Purpose |
|---|---|---|
| `enabled` | `true` | Master switch |
| `priority` | `100` | Filter ordering |
| `snapshot_dir` | `/tmp/ambs` | Snapshot JSON directory |
| `snapshot_ttl_seconds` | `3600` | Retention window before cleanup |
| `debug` | `false` | Verbose non-secret logging |

### `Action AMBS` — Valves
| Valve | Default | Purpose |
|---|---|---|
| `judge_api_url` | `https://api.openai.com/v1` | OpenAI-compatible Judge base URL |
| `judge_api_key` | *(empty)* | Bearer token (never logged) |
| `judge_model` | `gpt-4o-mini` | Judge model ID |
| `judge_timeout_seconds` | `30` | Async HTTP timeout |
| `w_accuracy` | `0.55` | Accuracy weight |
| `w_performance` | `0.30` | Performance (TTFT + TPS) weight |
| `w_efficiency` | `0.15` | Token efficiency (`100 − C`) weight |
| `cost_reference_tokens` | `2000` | Token count where `C = 50` |
| `min_accuracy_floor` | `50` | Minimum `A` required to pass gate |
| `threshold_worth` | `75` | Minimum `V` for `WORTH USING` |
| `threshold_marginal` | `50` | Minimum `V` for `MARGINAL` |

---

## 8. Result Card Layout (Embed)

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

Warnings displayed inline when applicable:
- **`usage_estimated = true`**: `"Token counts estimated (~len/4); upstream omitted usage."`
- **`finish_reason = "length"`**: `"Response truncated at max_tokens limit."`
- **`A < min_accuracy_floor`**: `"Failed minimum accuracy floor (< 50)."`

---

## 9. Deployment Summary

- **Install:** 2 functions in Open WebUI (`Filter AMBS` + `Action AMBS`)
- **Filter hooks:** `inlet`, `stream`, `outlet`
- **Action hook:** `action` (button label `AMBS`, uses `httpx.AsyncClient` + `__event_emitter__`)
- **Shared state:** `/tmp/ambs/{message_id}.json` (atomic writes, retained until `snapshot_ttl_seconds`)
- **External deps:** `httpx` (already present in Open WebUI's FastAPI runtime)
- **Companion Web App:** Evaluates model + settings combinations against benchmark suites using the exact same `P`, `C`, `E`, `A`, `V` formulas and Judge contract.
