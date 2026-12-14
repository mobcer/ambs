# ambs (v1.1)

Evaluate any model + settings combination in Open WebUI by scoring **accuracy** (external judge LLM) and **performance** (local stream telemetry), then rendering a verdict on whether that setup is worth using.

For the full technical specification, see [`PROJECT_DOCUMENTATION.md`](./PROJECT_DOCUMENTATION.md).

## Architecture

AMBS pairs two Open WebUI backend functions with a companion evaluation workbench:

1. **Filter AMBS (`inlet`, `stream`, `outlet`)** — Silently tracks `perf_counter()` timing, chunk throughput, tool calls, generation settings (`temperature`, `top_p`, `top_k`, `num_ctx`, `max_tokens`, `repeat_penalty`, `seed`), and multi-turn context, writing an atomic snapshot to `/tmp/ambs/{message_id}.json`.
2. **Action AMBS (`action`)** — Fires on clicking the **AMBS** button under a message, reads the snapshot, emits live status via `__event_emitter__`, scores accuracy asynchronously (`httpx.AsyncClient`) against an external OpenAI-compatible Judge LLM, caches the judgment, and renders the Verdict Card.

## Scoring Model (0–100 Scale)

- **Accuracy `A` (0–100):** Returned by the Judge LLM (`accuracy_score`, weighted ~50% `factuality`, 25% `completeness`, 25% `instruction_following`, plus a 1-sentence `reason`).
- **Performance `P` (0–100):** Measures responsiveness and speed only (`S_ttft`, `S_tps`, `S_chunks`, minus `tool_penalty`), without double-penalizing response length.
- **Cost `C` & Efficiency `E` (0–100):** `C = clamp(100 * total_tokens / (2 * cost_reference_tokens), 0, 100)` (default reference `2000` tokens) and `E = 100 - C`.
- **Verdict `V` (0–100):** `V = (wA·A + wP·P + wE·E) / (wA + wP + wE)` (defaults `0.55 / 0.30 / 0.15`).
  - **Accuracy Gate:** `A < min_accuracy_floor` (default `50`) → **Not Worth Using**
  - `V ≥ 75` → **Worth Using**
  - `50 ≤ V < 75` → **Marginal**
  - `V < 50` → **Not Worth Using**

## Reliability Safeguards (v1.1)

- Atomic snapshot writes (`.tmp` + `os.replace()`) and TTL cleanup for expired in-memory states and snapshot files.
- Safe fallbacks for non-streaming responses (`ttft_ms = total_ms`) and omitted `usage` fields (`~len/4` char estimate flagged as `usage_estimated`).
- Judge response parsing strips `<think>...</think>` blocks and markdown fences, clamps scores to `[0, 100]`, and retries once on malformed JSON or HTTP `429`/`5xx`.
