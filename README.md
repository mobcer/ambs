# AMBS — Avars Model Benchmarking System

Evaluate any model + settings combination in **Open WebUI (`0.14.0+`)** by combining **external Judge LLM accuracy** with **local stream, tool, and workload telemetry**, then rendering a star-rated verdict card directly inside your chat.

- **Current Versions:** `ambs_filter.py` **v1.2.0** · `ambs_action.py` **v1.3.1**
- **Target Platform:** Open WebUI `0.14.0+`

---

## Project Files

| File | Role |
|---|---|
| `ambs_filter.py` | **AMBS Filter** — Silent Open WebUI Filter (`inlet`, `stream`, `outlet`) capturing timing, tokens, settings, and RAG/tool/thinking workload signals. |
| `ambs_action.py` | **AMBS** — On-demand Open WebUI Action (`action`) with SOCKS5/HTTP proxy support, fallback Judge models, live web-search fact-checking, Proposal 3 fair scoring, and dark-mode embed card. |
| `README.md` | Project architecture, snapshot contract, scoring formulas, and Valves reference. |

---

## 1. Component Architecture

Open WebUI separates stream lifecycle hooks (required for `TTFT`, decode `tok/s`, chunks, and token counts) from per-message UI buttons. AMBS splits cleanly into two cooperating Python functions:

1. **`AMBS Filter` (`ambs_filter.py`, v1.2.0)**
   - Hooks: `async def inlet()`, `stream()`, `outlet()`
   - Captures request metadata, generation settings (`temperature`, `top_p`, `top_k`, `num_ctx`, `max_tokens`, `repeat_penalty`, `seed`), recent conversation turns, `perf_counter()` timing, chunk & reasoning chunk counts, tool calls, token usage, and workload signals (`files_count`, `sources_count`, `web_search_enabled`, `total_prompt_chars`, `reasoning_chars`, `visible_chars`).
   - Writes atomic snapshot JSON files to `/tmp/ambs/{message_id}.json` plus a secondary content-fingerprint lookup file `/tmp/ambs/fp_{hash}.json` (handling cases where Open WebUI reassigns a UI message UUID).

2. **`AMBS` (`ambs_action.py`, v1.3.1)**
   - Hook: `async def action()` (triggered by clicking the **AMBS** button beneath any assistant message)
   - Locates the snapshot by message ID or content fingerprint, builds an `EXECUTION CONTEXT` summary for private KB/tool awareness, and calls an OpenAI-compatible external Judge LLM via `httpx.AsyncClient` (with optional SOCKS5/HTTP proxy and fallback models).
   - Computes workload-adjusted **Answer Quality (`A`)**, **Speed (`P`)**, **Conciseness (`E`)**, and adaptive **Verdict (`V`)**, caches the Judge result (`judge_version: 2`), and renders an auto-sizing dark-mode embed card.

---

## 2. End-to-End Flow

1. User sends a prompt in Open WebUI.
2. `AMBS Filter` runs `inlet()`:
   - Records `inlet_perf = time.perf_counter()`, sweeps in-memory entries older than `300s`.
   - Extracts model ID/name, generation settings, system/total prompt chars, file attachments, web-search feature flags, tool schema presence, and recent turns.
3. During streaming, `AMBS Filter` runs `stream()`:
   - Records `first_token_perf` on the first chunk (`streaming = True`).
   - Counts total `chunks`, `content_chunks`, `reasoning_chunks` (OpenAI `reasoning_content` / `reasoning` or Ollama `thinking`), `tool_calls`, `finish_reason`, and token `usage` (including Ollama `eval_count` / `prompt_eval_count`).
4. When finished, `AMBS Filter` runs `outlet()`:
   - Computes `ttft_ms`, `total_ms`, `decode_ms`, `decode_tps`, `reasoning_chars`, `visible_chars`, and `sources_count`.
   - Estimates tokens (`~len(text) / 4`) if upstream omits `usage` (`usage_estimated: true`).
   - Atomically writes `{message_id}.json` and `fp_{hash}.json` (`write .tmp` → `os.replace()`), cleaning files older than `snapshot_ttl_seconds` (`86400s` default).
5. User clicks **AMBS** under an assistant message.
6. `AMBS` runs `action()`:
   - Uses cached judge output if `judge_model` and `judge_version == 2` match.
   - Otherwise optionally gathers live DuckDuckGo snippets (`ddgs` / `duckduckgo_search`, routed through `proxy_url`) or enables Groq `browser_search`, strips `<think>` blocks, truncates up to `32,000` chars, and queries `judge_model` (automatically falling back through `fallback_judge_models` on `429` / `5xx` / invalid JSON).
   - Scores `A`, `P`, `E`, `V` and renders the verdict card (or an inline diagnostic error card showing masked `proxy` and `endpoint` details).

---

## 3. Snapshot Contract (Schema v3)

Stored at `/tmp/ambs/{message_id}.json` (and `/tmp/ambs/fp_{hash}.json`):

```json
{
  "schema_version": 3,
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
  "system_prompt_chars": 0,
  "context_messages": [
    { "role": "user", "content": "…" }
  ],
  "user_prompt": "…original user text…",
  "assistant_text": "…full model response…",
  "timing": {
    "ttft_ms": 412.0,
    "total_ms": 6210.0,
    "decode_ms": 5798.0,
    "decode_tps": 112.9
  },
  "stream": {
    "streaming": true,
    "chunks": 188,
    "content_chunks": 171,
    "reasoning_chunks": 0,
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
  "workload": {
    "total_prompt_chars": 120,
    "files_count": 0,
    "sources_count": 0,
    "web_search_enabled": false,
    "has_tools_schema": false,
    "reasoning_chars": 0,
    "visible_chars": 2480
  },
  "cached_judge": {
    "judge_model": "gpt-4o-mini",
    "judge_version": 2,
    "result": {}
  }
}
```

---

## 4. Judge Prompt Contract

The external Judge LLM evaluates **accuracy only** (never speed or token cost):

```text
You are an impartial evaluator. Given a user PROMPT (and optional recent conversation context) and a model RESPONSE, score the response's ACCURACY only. Do NOT consider speed, cost, or style.

If EXECUTION CONTEXT indicates the model accessed private Knowledge Base (KB) files or local tools whose raw text is NOT shown to you:
- Do NOT penalize citations to internal document names, sections, or page/line numbers merely because you cannot inspect those private files.
- DO verify whether the model's claims, commands, code/scripts, and reasoning are technically sound, internally consistent, honest about KB gaps, and follow all user instructions.

Return a strict JSON object with these fields:
  accuracy_score        int  0-100   overall accuracy (composite)
  factuality            int  0-100   are claims true / technically sound
  completeness          int  0-100   does it answer the whole prompt
  instruction_following int  0-100   does it follow explicit constraints
  task_complexity       str          one of: "simple", "standard", "complex"
  reason                str          one-sentence justification

The composite accuracy_score should reflect roughly 50% factuality, 25% completeness, 25% instruction_following.
Return ONLY the JSON object. No prose, no markdown fences.
```

---

## 5. Scoring Formulas (Proposal 3: Fair Workload-Adjusted Scoring)

When **`[Scoring] Fair Workload-Adjusted Scoring`** (`adaptive_fair_scoring`) is **ON** (default), AMBS classifies each request into:
- **`Quick Q&A` (`simple`)**
- **`Standard Task` (`standard`)**
- **`Deep / Tool-Assisted` (`complex`)** — automatically promoted when KB/large context, web search, multiple tool calls, or `<think>` reasoning are detected.

### Speed Score `P` (0–100)
```text
kb_prep_s        = min(25, prompt_tokens / 1000)
tool_prep_s      = min(75, tool_calls * 3.0 + sources_count * 1.5 + search_hint)
thinking_s       = min(30, reasoning_tokens_est / 40)
expected_prep_s  = base_prep(tier) + kb_prep_s + tool_prep_s + thinking_s   // base: 1.2s / 2.5s / 4.0s
expected_total_s = expected_prep_s + max(0.5, completion_tokens / 35)
speed_ratio      = expected_total_s / max(0.25, total_s)

S_ratio = 75 + 25 * clamp((speed_ratio - 1) / 0.45, 0, 1)   (if speed_ratio >= 1; else 75 * speed_ratio)
S_tps   = clamp((decode_tps / 45) * 100, 0, 100)
P       = round(clamp(0.65 * S_ratio + 0.35 * S_tps, 0, 100))
```

### Cost `C`, Conciseness `E`, Accuracy `A`, and Adaptive Verdict `V` (0–100)
Conciseness measures **visible reply length** (ignoring hidden `<think>`/tool tokens and large KB context) and grants a prompt-scope bonus when the user asks a long, multi-part prompt:

```text
reply_tokens       = min(completion_tokens, visible_tokens_est)
effective_tokens   = reply_tokens + 0.15 * min(prompt_tokens, 1200)
prompt_scope_bonus = min(1500, max(0, (len(user_prompt) - 250) * 0.6))   (0 for simple)
effective_ref      = max(400, cost_reference_tokens * {simple: 0.45, standard: 1.0, complex: 2.2} + prompt_scope_bonus)

C = round(clamp(100 * effective_tokens / (2 * effective_ref), 0, 100))
E = round(clamp(100 - C, 0, 100))
A = clamp(judge.accuracy_score, 0, 100)

Weights:
  Quick Q&A (simple):              wA=0.45, wP=0.40, wE=0.15
  Standard Task:                   configured Valves (default 0.55 / 0.30 / 0.15)
  Deep / Tool-Assisted (complex):  wA=0.75, wP=0.15, wE=0.10

V = round(wA * A + wP * P + wE * E, 1)
```

*(Turning `adaptive_fair_scoring` OFF reverts to the classic fixed-weight baseline.)*

**Hard Accuracy Gate:**

```text
if A < min_accuracy_floor (default 50):    -> Not Recommended
elif V >= threshold_worth (default 75):    -> Worth Using
elif V >= threshold_marginal (default 50): -> Okay, with caveats
else:                                      -> Not Recommended
```

---

## 6. Valves Configuration

### `AMBS Filter` (`ambs_filter.py`)
| Valve | Default | Purpose |
|---|---|---|
| `enabled` | `true` | Master switch |
| `priority` | `100` | Filter ordering |
| `snapshot_dir` | `/tmp/ambs` | Snapshot JSON directory |
| `snapshot_ttl_seconds` | `86400` | Snapshot retention window (24h) before cleanup |
| `debug` | `false` | Verbose non-secret console logging |

### `AMBS` (`ambs_action.py`)
Valves are grouped by `[API]`, `[Proxy]`, `[Web Search]`, `[Scoring]`, and `[Storage]`. Saving validates URL/proxy syntax offline without running network tests.

| Group | Valve | Default | Purpose |
|---|---|---|---|
| `[API]` | `judge_api_url` | `https://api.openai.com/v1` | OpenAI-compatible Judge base URL (also supports `/v1beta/openai`) |
| `[API]` | `judge_api_key` | *(empty)* | Masked Bearer token / API key |
| `[API]` | `judge_model` | `gpt-4o-mini` | Primary Judge model ID |
| `[API]` | `fallback_judge_models` | *(empty)* | Comma-separated backup Judge models tried on `429`/`5xx`/400+ |
| `[API]` | `reasoning_effort` | *(empty)* | Optional reasoning effort for thinking Judge models (`low`, `minimal`, `medium`) |
| `[API]` | `judge_timeout_seconds` | `60` | Async HTTP timeout (`5–300s`) |
| `[Proxy]` | `proxy_url` | *(empty)* | Optional SOCKS5 / HTTP proxy (`socks5h://127.0.0.1:10808`, `http://...`, or bare `host:port`) |
| `[Web Search]` | `enable_web_search` | `false` | Live web search context via `ddgs` (through proxy) or Groq `browser_search` |
| `[Scoring]` | `adaptive_fair_scoring` | `true` | Workload-adjusted speed, token budget, and verdict weights |
| `[Scoring]` | `w_accuracy` | `0.55` | Standard task accuracy weight |
| `[Scoring]` | `w_performance` | `0.30` | Standard task speed weight |
| `[Scoring]` | `w_efficiency` | `0.15` | Standard task conciseness weight |
| `[Scoring]` | `cost_reference_tokens` | `2000` | Base token budget for Standard tasks |
| `[Scoring]` | `min_accuracy_floor` | `50` | Minimum `A` required to pass gate |
| `[Scoring]` | `threshold_worth` | `75` | Minimum `V` for `Worth Using` |
| `[Scoring]` | `threshold_marginal` | `50` | Minimum `V` for `Okay, with caveats` |
| `[Storage]` | `snapshot_dir` | `/tmp/ambs` | Directory shared with `AMBS Filter` |

---

## 7. Result Card Layout (Dark-Mode Auto-Resizing Embed)

```text
┌──────────────────────────────────────────────────────────────────────┐
│  AMBS Review · Qwen 2.5 14B                     Checked by gpt-4o    │
├──────────────────────────────────────────────────────────────────────┤
│  Worth Using   [Standard Task]               81/100  ★★★★☆           │
│  Accurate, responsive, and easy to read—good to use.                 │
├──────────────────────────────────────────────────────────────────────┤
│  Answer Quality                              85/100  ★★★★☆           │
│  █████████████████░░░                                                │
│  Accurate: 90% · Complete: 80% · Followed prompt: 85%                │
│  "Solid explanation, missed one minor edge case."                     │
│                                                                      │
│  Speed                                       78/100  ★★★★☆           │
│  ███████████████░░░░░                                                │
│  Fast — started in 0.6s, total 5.8s                                  │
│  Baseline for Standard Task · fair target ~8.2s                      │
│                                                                      │
│  Conciseness                                 76/100  ★★★★☆           │
│  ███████████████░░░░░                                                │
│  Balanced length (420 words)                                         │
├──────────────────────────────────────────────────────────────────────┤
│  ▸ Technical details (profile, settings, timing, tokens, formula)    │
└──────────────────────────────────────────────────────────────────────┘
```
