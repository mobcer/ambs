"""
title: AMBS
author: mobcer
version: 1.3.1
description: Scores model accuracy with an external OpenAI-compatible Judge LLM (with SOCKS5/HTTP proxy support) and combines it with AMBS Filter telemetry using workload-adjusted fair scoring.
required_open_webui_version: 0.14.0
"""

from __future__ import annotations

import asyncio
import hashlib
import html
import json
import os
import re
import uuid
from typing import Any, Optional
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel, Field, field_validator, model_validator


JUDGE_SYSTEM_PROMPT = """You are an impartial evaluator. Given a user PROMPT (and optional recent conversation context) and a model RESPONSE, score the response's ACCURACY only. Do NOT consider speed, cost, or style.

If EXECUTION CONTEXT indicates the model accessed private Knowledge Base (KB) files or local tools whose raw text is NOT shown to you:
- Do NOT penalize citations to internal document names, sections, or page/line numbers merely because you cannot inspect those private files.
- DO verify whether the model's claims, commands, code/scripts, and reasoning are technically sound, internally consistent, honest about KB gaps, and follow all user instructions.

Return a strict JSON object with these fields:
  accuracy_score        int  0-100   overall accuracy (composite)
  factuality            int  0-100   are claims true / technically sound
  completeness          int  0-100   does it answer the whole prompt
  instruction_following int  0-100   does it follow explicit constraints
  task_complexity       str          one of: "simple", "standard", "complex"
                                     ("simple" = quick lookup/math/definition; "standard" = normal Q&A/coding; "complex" = deep architecture, troubleshooting, config, or multi-step research)
  reason                str          one-sentence justification

The composite accuracy_score should reflect roughly 50% factuality, 25% completeness, 25% instruction_following.
Return ONLY the JSON object. No prose, no markdown fences."""


def _clamp(val: float, low: float, high: float) -> float:
    return max(low, min(high, val))


def _clamp_int(val: Any) -> int:
    try:
        return int(_clamp(round(float(val)), 0, 100))
    except (TypeError, ValueError):
        return 0


def _sanitize_id(raw_id: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_.-]", "", raw_id.strip())


def _strip_reasoning(text: str) -> str:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    cleaned = re.sub(r"<details[^>]*>[\s\S]*?</details>", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _text_fingerprint(chat_id: str, assistant_text: str) -> str:
    normalized = _strip_reasoning(assistant_text)[:400]
    payload = f"{chat_id}:{normalized}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


def _extract_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                text = item.get("text")
                if isinstance(text, str):
                    parts.append(text)
            elif isinstance(item, str):
                parts.append(item)
        return "\n".join(parts)
    return ""


def _format_exc(exc: Optional[BaseException]) -> str:
    if exc is None:
        return "Unknown error"
    msg = str(exc).strip()
    name = type(exc).__name__
    return f"{name}: {msg}" if msg else name


def _extract_api_error(resp: httpx.Response) -> str:
    try:
        payload = resp.json()
        if isinstance(payload, list) and payload and isinstance(payload[0], dict):
            payload = payload[0]
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict) and err.get("message"):
                return str(err["message"])[:240]
            if payload.get("message"):
                return str(payload["message"])[:240]
    except Exception:
        pass
    text = resp.text.strip()
    if "<html" in text.lower() or "<!doctype" in text.lower():
        title_match = re.search(r"<title>(.*?)</title>", text, flags=re.IGNORECASE | re.DOTALL)
        title = re.sub(r"\s+", " ", title_match.group(1)).strip() if title_match else f"HTTP {resp.status_code}"
        if resp.status_code == 403:
            return f"{title} — blocked at network/edge before reaching API (check VPN/proxy, IP/region, or payload)."
        return f"{title} (HTML error page returned by server/proxy)."
    return text[:240] if text else f"HTTP {resp.status_code}"


def _resolve_openai_urls(raw_base: str) -> tuple[str, str]:
    base = raw_base.strip().rstrip("/")
    parsed_url = urlparse(base)
    if base.endswith("/chat/completions"):
        return base, base[: -len("/chat/completions")] + "/models"
    if parsed_url.path and parsed_url.path != "/":
        return f"{base}/chat/completions", f"{base}/models"
    return f"{base}/v1/chat/completions", f"{base}/v1/models"


def _normalize_proxy_url(raw_proxy: str) -> Optional[str]:
    val = raw_proxy.strip()
    if not val:
        return None
    if "://" not in val:
        val = f"socks5h://{val}"
    parsed = urlparse(val)
    scheme = parsed.scheme.lower()
    if scheme not in ("socks5", "socks5h", "socks4", "socks4a", "http", "https"):
        raise ValueError(
            f"Unsupported proxy scheme '{scheme}'. Use socks5h://, socks5://, http://, or https://."
        )
    if not parsed.hostname:
        raise ValueError("proxy_url is missing a host (example: socks5h://127.0.0.1:10808).")
    return val


def _mask_proxy_url(proxy_url: Optional[str]) -> str:
    if not proxy_url:
        return "(direct / none)"
    parsed = urlparse(proxy_url)
    if not parsed.hostname:
        return proxy_url
    port_part = f":{parsed.port}" if parsed.port else ""
    if parsed.username is not None or parsed.password is not None:
        user_part = parsed.username or ""
        auth_part = f"{user_part}:***@" if parsed.password is not None else f"{user_part}@"
    else:
        auth_part = ""
    return f"{parsed.scheme}://{auth_part}{parsed.hostname}{port_part}"


def _build_async_client(timeout_cfg: httpx.Timeout, proxy_url: Optional[str]) -> httpx.AsyncClient:
    try:
        if proxy_url:
            return httpx.AsyncClient(timeout=timeout_cfg, proxy=proxy_url)
        return httpx.AsyncClient(timeout=timeout_cfg)
    except (ImportError, ValueError) as exc:
        msg = str(exc).lower()
        if "socksio" in msg or "socks" in msg:
            raise ValueError(
                "SOCKS proxy requires 'socksio' (install in Open WebUI venv with: pip install \"httpx[socks]\")."
            ) from exc
        raise


def _parse_judge_json(raw_text: str) -> dict[str, Any]:
    without_think = re.sub(r"<think>[\s\S]*?</think>", "", raw_text, flags=re.IGNORECASE).strip()
    without_fences = re.sub(r"^```(?:json)?\s*|\s*```$", "", without_think, flags=re.IGNORECASE).strip()
    decoder = json.JSONDecoder()
    obj: Optional[dict[str, Any]] = None
    for idx, ch in enumerate(without_fences):
        if ch != "{":
            continue
        try:
            parsed, _ = decoder.raw_decode(without_fences[idx:])
            if isinstance(parsed, dict):
                obj = parsed
                break
        except json.JSONDecodeError:
            continue
    if obj is None:
        snippet = without_fences[:140].replace("\n", " ")
        raise ValueError(f"Judge response did not contain valid JSON (got: {snippet!r}).")
    reason = obj.get("reason")
    raw_complexity = str(obj.get("task_complexity") or "").strip().lower()
    complexity = raw_complexity if raw_complexity in ("simple", "standard", "complex") else ""
    return {
        "accuracy_score": _clamp_int(obj.get("accuracy_score")),
        "factuality": _clamp_int(obj.get("factuality")),
        "completeness": _clamp_int(obj.get("completeness")),
        "instruction_following": _clamp_int(obj.get("instruction_following")),
        "task_complexity": complexity,
        "reason": reason.strip() if isinstance(reason, str) and reason.strip() else "No justification provided.",
    }


def _truncate_for_judge(text: str, max_chars: int = 32000) -> str:
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned
    head = max_chars // 2
    tail = max_chars - head - 40
    return f"{cleaned[:head]}\n\n...[truncated for judge]...\n\n{cleaned[-tail:]}"


def _build_search_query(prompt_text: str, max_len: int = 180) -> str:
    lines = [
        re.sub(r"^[\s\*\-\d\.]+", "", line).strip()
        for line in prompt_text.splitlines()
        if line.strip()
    ]
    joined = " ".join(lines)
    cleaned = re.sub(r"\s+", " ", joined).strip()
    return cleaned[:max_len]


def _run_ddgs_sync(query: str, max_results: int = 5, proxy_url: Optional[str] = None) -> str:
    if not query:
        return ""
    ddgs_cls = None
    try:
        from ddgs import DDGS  # type: ignore
        ddgs_cls = DDGS
    except Exception:
        try:
            from duckduckgo_search import DDGS  # type: ignore
            ddgs_cls = DDGS
        except Exception:
            return ""

    proxy_candidates: list[Optional[str]] = []
    if proxy_url:
        proxy_candidates.append(proxy_url)
        if proxy_url.startswith("socks5h://"):
            proxy_candidates.append("socks5://" + proxy_url[len("socks5h://"):])
    else:
        proxy_candidates.append(None)

    rows: list[Any] = []
    for p_url in proxy_candidates:
        try:
            client = ddgs_cls(proxy=p_url, timeout=10) if p_url else ddgs_cls()
            rows = list(client.text(query, max_results=max_results))
            if rows:
                break
        except TypeError:
            try:
                client = ddgs_cls(proxies=p_url) if p_url else ddgs_cls()
                rows = list(client.text(query, max_results=max_results))
                if rows:
                    break
            except Exception:
                continue
        except Exception:
            continue

    if not rows:
        return ""

    bullets: list[str] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        title = str(row.get("title") or "").strip()
        body = str(row.get("body") or row.get("snippet") or "").strip()
        href = str(row.get("href") or row.get("link") or "").strip()
        if title or body:
            bullets.append(f"- {title}: {body[:260]} ({href})".strip())
    return "\n".join(bullets)


async def _fetch_web_search_context(prompt_text: str, proxy_url: Optional[str] = None) -> str:
    query = _build_search_query(prompt_text)
    if not query:
        return ""
    try:
        return await asyncio.wait_for(asyncio.to_thread(_run_ddgs_sync, query, 5, proxy_url), timeout=12.0)
    except Exception:
        return ""


def _build_judge_user_message(snapshot: dict[str, Any], web_context: str = "") -> str:
    parts: list[str] = []
    ctx = snapshot.get("context_messages")
    if isinstance(ctx, list) and len(ctx) > 0:
        parts.append("RECENT CONTEXT")
        parts.append("--------------")
        for turn in ctx:
            if isinstance(turn, dict):
                role = str(turn.get("role", "user")).upper()
                content = str(turn.get("content", "")).strip()
                if content:
                    parts.append(f"[{role}]: {content}")
        parts.append("")

    tools = snapshot.get("tools", {}) if isinstance(snapshot.get("tools"), dict) else {}
    usage = snapshot.get("usage", {}) if isinstance(snapshot.get("usage"), dict) else {}
    workload = snapshot.get("workload", {}) if isinstance(snapshot.get("workload"), dict) else {}
    tool_calls = int(tools.get("tool_calls") or 0)
    sources_count = int(workload.get("sources_count") or 0)
    files_count = int(workload.get("files_count") or 0)
    prompt_tokens = int(usage.get("prompt_tokens") or 0)
    web_used = bool(workload.get("web_search_enabled", False))
    if tool_calls > 0 or sources_count > 0 or files_count > 0 or prompt_tokens >= 1800 or web_used:
        exec_notes: list[str] = []
        if tool_calls > 0:
            exec_notes.append(f"{tool_calls} tool/KB call(s)")
        if sources_count > 0:
            exec_notes.append(f"{sources_count} retrieved source(s)")
        if files_count > 0:
            exec_notes.append(f"{files_count} attached file(s)")
        if prompt_tokens >= 1800:
            exec_notes.append(f"{prompt_tokens} prompt/context tokens")
        if web_used:
            exec_notes.append("web search enabled")
        parts.extend(
            [
                "EXECUTION CONTEXT",
                "-----------------",
                f"The evaluated model ran with: {', '.join(exec_notes)}. Raw internal KB/tool payloads are not attached here.",
                "",
            ]
        )

    if web_context.strip():
        parts.extend(
            [
                "WEB SEARCH CONTEXT (for fact-checking)",
                "--------------------------------------",
                web_context.strip(),
                "",
            ]
        )

    user_prompt = _truncate_for_judge(str(snapshot.get("user_prompt") or "")) or "(empty prompt)"
    raw_assistant = str(snapshot.get("assistant_text") or "")
    visible_assistant = _strip_reasoning(raw_assistant) or raw_assistant
    assistant_text = _truncate_for_judge(visible_assistant) or "(empty response)"

    parts.extend(
        [
            "PROMPT",
            "------",
            user_prompt,
            "",
            "RESPONSE",
            "--------",
            assistant_text,
        ]
    )
    return "\n".join(parts)


def _format_settings(settings: dict[str, Any]) -> str:
    if not isinstance(settings, dict):
        return ""
    items: list[str] = []
    for key, label in (
        ("temperature", "temp"),
        ("top_p", "top_p"),
        ("top_k", "top_k"),
        ("num_ctx", "ctx"),
        ("max_tokens", "max_tok"),
        ("seed", "seed"),
    ):
        val = settings.get(key)
        if val is not None:
            items.append(f"{label}={val}")
    return " · ".join(items)


def _bar_html(pct: float, color: str) -> str:
    w = int(_clamp(round(pct), 0, 100))
    return (
        '<div style="height:6px;width:100%;background:rgba(255,255,255,0.10);border-radius:999px;overflow:hidden;margin-top:5px;">'
        f'<div style="height:100%;width:{w}%;background:{color};border-radius:999px;"></div>'
        "</div>"
    )


def _stars_html(score_100: float, size: int = 15, uid: str = "s") -> str:
    stars_val = round(_clamp(score_100, 0.0, 100.0) / 10.0) / 2.0
    star_path = "M12 2.2l2.92 6.08 6.68.92-4.86 4.68 1.18 6.64L12 17.34l-5.92 3.18 1.18-6.64L2.4 9.2l6.68-.92L12 2.2z"
    svgs: list[str] = []
    for i in range(5):
        diff = stars_val - i
        if diff >= 1.0:
            fill = "#fbbf24"
            defs = ""
        elif diff >= 0.5:
            gid = f"hg-{uid}-{i}"
            defs = (
                f'<defs><linearGradient id="{gid}" x1="0%" y1="0%" x2="100%" y2="0%">'
                '<stop offset="50%" stop-color="#fbbf24"/>'
                '<stop offset="50%" stop-color="#334155"/>'
                "</linearGradient></defs>"
            )
            fill = f"url(#{gid})"
        else:
            fill = "#334155"
            defs = ""
        svgs.append(
            f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" style="display:block;flex-shrink:0;" aria-hidden="true">'
            f'{defs}<path d="{star_path}" fill="{fill}"/></svg>'
        )
    return (
        f'<span title="{stars_val:.1f} / 5 stars" '
        'style="display:inline-flex;align-items:center;gap:2px;vertical-align:middle;">'
        + "".join(svgs)
        + "</span>"
    )


def _wrap_embed_html(inner_html: str) -> str:
    return f"""<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
</head>
<body style="margin:0;padding:2px 0;background:transparent;overflow:hidden;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;">
{inner_html}
<script>
(function () {{
  function reportHeight() {{
    var b = document.body;
    var el = document.documentElement;
    var h = Math.max(b ? b.scrollHeight : 0, el ? el.scrollHeight : 0);
    if (h > 0 && window.parent) {{
      window.parent.postMessage({{ type: 'iframe:height', height: h + 4 }}, '*');
    }}
  }}
  window.addEventListener('load', reportHeight);
  if (typeof ResizeObserver !== 'undefined' && document.body) {{
    new ResizeObserver(reportHeight).observe(document.body);
  }}
  setTimeout(reportHeight, 30);
  setTimeout(reportHeight, 150);
}})();
</script>
</body>
</html>"""


def _human_takeaway(scores: dict[str, Any], worth: int, marginal: int) -> str:
    a, p, e, v = scores["A"], scores["P"], scores["E"], scores["V"]
    if scores["accuracy_gate_failed"]:
        return "Accuracy fell below your minimum standard, so this answer is not reliable."
    if v >= worth:
        if p < 55:
            return "Accurate and helpful, though the reply took a while to generate."
        if e < 55:
            return "Accurate and helpful, though the reply was longer than necessary."
        return "Accurate, responsive, and easy to read—good to use."
    if v >= marginal:
        if a < 70:
            return "Usable starting point, but some details or instructions were missed."
        if p < 50:
            return "Good answer quality, held back by slow generation speed."
        if e < 50:
            return "Good answer quality, but much longer and wordier than needed."
        return "Decent answer overall, with room to improve speed or precision."
    if a < 60:
        return "Too many accuracy or completeness gaps for this prompt."
    return "Too slow or unfocused to recommend for everyday use."


def _reasoning_chars_fallback(text: str) -> int:
    total = 0
    for m in re.finditer(r"<think>[\s\S]*?</think>", text, flags=re.IGNORECASE):
        total += len(m.group(0))
    for m in re.finditer(r"<details[^>]*>[\s\S]*?</details>", text, flags=re.IGNORECASE):
        total += len(m.group(0))
    return total


def _human_speed_summary(ttft_ms: float, total_s: float, perf_score: int) -> str:
    speed_label = "Fast" if perf_score >= 75 else ("Moderate" if perf_score >= 45 else "Slow")
    start_s = ttft_ms / 1000.0
    start_str = "under 0.5s" if start_s < 0.5 else f"{start_s:.1f}s"
    total_str = f"{total_s:.1f}s" if total_s >= 1.0 else f"{round(total_s * 1000)}ms"
    return f"{speed_label} — started in {start_str}, total {total_str}"


def _human_length_summary(word_count: int, eff_score: int) -> str:
    length_label = "Focused & concise" if eff_score >= 80 else ("Balanced length" if eff_score >= 50 else "Long / wordy")
    unit = "word" if word_count == 1 else "words"
    return f"{length_label} ({word_count:,} {unit})"


class Action:
    class Valves(BaseModel):
        # ── 1. Judge API ───────────────────────────────────────────────────────
        judge_api_url: str = Field(
            default="https://api.openai.com/v1",
            title="[API] Endpoint URL",
            description="OpenAI-compatible Judge LLM base URL (e.g. https://api.openai.com/v1, https://generativelanguage.googleapis.com/v1beta/openai, or http://127.0.0.1:11434/v1).",
        )
        judge_api_key: str = Field(
            default="",
            title="[API] API Key",
            description="Bearer token / API key for the Judge LLM endpoint (leave blank for local Ollama).",
            json_schema_extra={"input": {"type": "password"}},
        )
        judge_model: str = Field(
            default="gpt-4o-mini",
            title="[API] Primary Judge Model",
            description="Primary Model ID on the Judge endpoint used to score response accuracy.",
        )
        fallback_judge_models: str = Field(
            default="",
            title="[API] Fallback Models",
            description="Optional comma-separated backup Judge models to try if the primary returns 429/503 (e.g. gemini-2.5-flash,gemini-3.5-flash-lite).",
        )
        reasoning_effort: str = Field(
            default="",
            title="[API] Reasoning Effort",
            description="Optional reasoning effort for thinking Judge models (e.g. low, minimal, medium). Leave empty for endpoint default.",
        )
        judge_timeout_seconds: int = Field(
            default=60,
            ge=5,
            le=300,
            title="[API] Timeout (Seconds)",
            description="HTTP timeout in seconds when waiting for the Judge LLM.",
        )

        # ── 2. Proxy & Web Search ──────────────────────────────────────────────
        proxy_url: str = Field(
            default="",
            title="[Proxy] SOCKS5 / HTTP Proxy URL",
            description="Optional proxy for API & search (e.g. socks5h://127.0.0.1:10808, socks5://user:pass@127.0.0.1:10808, or http://127.0.0.1:10809). Bare host:port defaults to socks5h://.",
        )
        enable_web_search: bool = Field(
            default=False,
            title="[Web Search] Live Fact-Checking",
            description="When ON, AMBS fetches live web search snippets (via Open WebUI's search library or Groq browser_search) so the Judge can verify facts online.",
        )

        # ── 3. Scoring Weights & Thresholds ────────────────────────────────────
        adaptive_fair_scoring: bool = Field(
            default=True,
            title="[Scoring] Fair Workload-Adjusted Scoring",
            description="Adjusts speed baseline, token budget, and verdict weights for Simple vs Standard vs Complex/tool-assisted prompts (KB, web search, thinking). Turn OFF for fixed weights.",
        )
        w_accuracy: float = Field(
            default=0.55,
            ge=0.0,
            le=1.0,
            title="[Scoring] Accuracy Weight",
            description="Verdict weight for Accuracy (A) on Standard tasks (or all tasks when Fair Workload-Adjusted Scoring is OFF).",
        )
        w_performance: float = Field(
            default=0.30,
            ge=0.0,
            le=1.0,
            title="[Scoring] Speed Weight",
            description="Verdict weight for Speed (P) on Standard tasks (or all tasks when Fair Workload-Adjusted Scoring is OFF).",
        )
        w_efficiency: float = Field(
            default=0.15,
            ge=0.0,
            le=1.0,
            title="[Scoring] Conciseness Weight",
            description="Verdict weight for Conciseness (E) on Standard tasks (or all tasks when Fair Workload-Adjusted Scoring is OFF).",
        )
        cost_reference_tokens: int = Field(
            default=2000,
            ge=100,
            title="[Scoring] Token Budget Reference",
            description="Base token budget for Standard tasks (automatically scaled down for Simple Q&A and up for Complex tasks when Fair Scoring is ON).",
        )
        min_accuracy_floor: int = Field(
            default=50,
            ge=0,
            le=100,
            title="[Scoring] Minimum Accuracy Gate",
            description="Hard minimum Accuracy score required; below this forces Not Recommended.",
        )
        threshold_worth: int = Field(
            default=75,
            ge=1,
            le=100,
            title="[Scoring] Worth Using Threshold",
            description="Minimum Verdict score V required for Worth Using.",
        )
        threshold_marginal: int = Field(
            default=50,
            ge=1,
            le=100,
            title="[Scoring] Caveats Threshold",
            description="Minimum Verdict score V required for Okay, with caveats.",
        )

        # ── 4. Storage ─────────────────────────────────────────────────────────
        snapshot_dir: str = Field(
            default="/tmp/ambs",
            title="[Storage] Snapshot Directory",
            description="Directory where AMBS Filter stores telemetry snapshot JSON files.",
        )

        @field_validator(
            "snapshot_dir",
            "judge_api_url",
            "judge_api_key",
            "judge_model",
            "fallback_judge_models",
            "reasoning_effort",
            "proxy_url",
            mode="before",
        )
        @classmethod
        def _coerce_none_to_str(cls, v: Any) -> str:
            return "" if v is None else str(v)

        @model_validator(mode="after")
        def _validate_settings(self) -> "Action.Valves":
            # Offline syntax checks only — never run network calls when saving Valves.
            base = self.judge_api_url.strip().rstrip("/")
            if base and not (base.startswith("http://") or base.startswith("https://")):
                raise ValueError("judge_api_url must start with http:// or https://")
            normalized_proxy = _normalize_proxy_url(self.proxy_url)
            self.proxy_url = normalized_proxy or ""
            return self

    def __init__(self) -> None:
        self.valves = self.Valves()

    async def _emit_status(self, emitter: Any, description: str, done: bool) -> None:
        if emitter:
            await emitter({"type": "status", "data": {"description": description, "done": done}})

    async def _emit_notice(self, emitter: Any, kind: str, content: str) -> None:
        if emitter:
            await emitter({"type": "notification", "data": {"type": kind, "content": content}})

    def _classify_workload(self, snapshot: dict[str, Any], judge: dict[str, Any]) -> dict[str, Any]:
        usage = snapshot.get("usage", {})
        tools = snapshot.get("tools", {})
        stream = snapshot.get("stream", {})
        workload = snapshot.get("workload", {}) if isinstance(snapshot.get("workload"), dict) else {}

        prompt_tokens = int(usage.get("prompt_tokens") or 0)
        completion_tokens = int(usage.get("completion_tokens") or 0)
        tool_calls = int(tools.get("tool_calls") or 0)
        reasoning_chunks = int(stream.get("reasoning_chunks") or 0)

        assistant_text = str(snapshot.get("assistant_text") or "")
        user_prompt = str(snapshot.get("user_prompt") or "")
        sys_chars = int(snapshot.get("system_prompt_chars") or 0)

        files_count = int(workload.get("files_count") or 0)
        sources_count = int(workload.get("sources_count") or 0)
        web_search_enabled = bool(workload.get("web_search_enabled", False))
        total_prompt_chars = int(workload.get("total_prompt_chars") or (len(user_prompt) + sys_chars))
        reasoning_chars = int(workload.get("reasoning_chars") or _reasoning_chars_fallback(assistant_text))

        factors: list[str] = []
        if files_count > 0 or sources_count > 0 or prompt_tokens >= 1800 or total_prompt_chars >= 7000:
            factors.append("KB/context")
        if web_search_enabled:
            factors.append("web search")
        if tool_calls > 0:
            factors.append(f"{tool_calls} tool" if tool_calls == 1 else f"{tool_calls} tools")
        if reasoning_chars > 120 or reasoning_chunks > 3:
            factors.append("thinking")

        tier = str(judge.get("task_complexity") or "").strip().lower()
        if tier not in ("simple", "standard", "complex"):
            if len(factors) >= 2 or len(user_prompt) > 350 or completion_tokens > 900:
                tier = "complex"
            elif len(factors) == 0 and len(user_prompt) < 120 and completion_tokens <= 450:
                tier = "simple"
            else:
                tier = "standard"

        # Upgrade complexity if actual tool/RAG/thinking work happened on the request
        if len(factors) >= 2 or tool_calls >= 2 or sources_count >= 3 or prompt_tokens >= 3000:
            tier = "complex"
        elif len(factors) == 1 and tier == "simple":
            tier = "standard"

        return {
            "tier": tier,
            "factors": factors,
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "tool_calls": tool_calls,
            "sources_count": sources_count,
            "web_search_enabled": web_search_enabled,
            "reasoning_chars": reasoning_chars,
            "reasoning_chunks": reasoning_chunks,
        }

    def _compute_scores(self, snapshot: dict[str, Any], judge: dict[str, Any]) -> dict[str, Any]:
        timing = snapshot.get("timing", {})
        stream = snapshot.get("stream", {})
        usage = snapshot.get("usage", {})

        ttft_ms = float(timing.get("ttft_ms") or 0.0)
        total_ms = max(1.0, float(timing.get("total_ms") or 1.0))
        total_s = max(0.25, total_ms / 1000.0)
        decode_tps = float(timing.get("decode_tps") or 0.0)
        streaming = bool(stream.get("streaming", True))
        chunks = int(stream.get("chunks") or 0)
        total_tokens = int(usage.get("total_tokens") or 0)
        chunk_tps = chunks / (total_ms / 1000.0)

        wl = self._classify_workload(snapshot, judge)
        tier = wl["tier"]
        prompt_tokens = wl["prompt_tokens"]
        completion_tokens = wl["completion_tokens"]
        tool_calls = wl["tool_calls"]
        sources_count = wl["sources_count"]
        web_search_enabled = wl["web_search_enabled"]
        reasoning_chars = wl["reasoning_chars"]
        reasoning_chunks = wl["reasoning_chunks"]

        ref_tokens = max(1, int(self.valves.cost_reference_tokens))
        acc_score = _clamp_int(judge.get("accuracy_score"))

        if self.valves.adaptive_fair_scoring:
            # Workload-adjusted expected duration (credits KB/context, tools/search, and thinking)
            base_prep_s = {"simple": 1.2, "standard": 2.5, "complex": 4.0}[tier]
            kb_prep_s = min(25.0, prompt_tokens / 1000.0)
            search_hint_s = 2.5 if (web_search_enabled and sources_count == 0 and tool_calls == 0) else 0.0
            tool_prep_s = min(75.0, tool_calls * 3.0 + sources_count * 1.5 + search_hint_s)
            reasoning_tokens_est = max(reasoning_chars / 4.0, reasoning_chunks * 1.5)
            thinking_s = min(30.0, reasoning_tokens_est / 40.0)

            expected_prep_s = base_prep_s + kb_prep_s + tool_prep_s + thinking_s
            expected_gen_s = max(0.5, completion_tokens / 35.0)
            expected_total_s = expected_prep_s + expected_gen_s
            speed_ratio = expected_total_s / total_s

            if speed_ratio >= 1.0:
                s_ratio = 75.0 + 25.0 * _clamp((speed_ratio - 1.0) / 0.45, 0.0, 1.0)
            else:
                s_ratio = 75.0 * _clamp(speed_ratio, 0.0, 1.0)

            s_tps = _clamp((decode_tps / 45.0) * 100.0, 0.0, 100.0)
            perf_score = round(_clamp(0.65 * s_ratio + 0.35 * s_tps, 0.0, 100.0))

            # Workload-adjusted Conciseness: measure visible reply length (exclude hidden <think>/tool tokens & large KB context)
            raw_assistant = str(snapshot.get("assistant_text") or "")
            visible_text = _strip_reasoning(raw_assistant) or raw_assistant
            visible_tokens_est = max(1, round(len(visible_text) / 4.0)) if visible_text.strip() else completion_tokens
            reply_tokens = min(completion_tokens, visible_tokens_est) if completion_tokens > 0 else visible_tokens_est
            effective_tokens = reply_tokens + 0.15 * min(prompt_tokens, 1200)

            user_prompt_len = len(str(snapshot.get("user_prompt") or ""))
            prompt_scope_bonus = min(1500.0, max(0.0, (user_prompt_len - 250) * 0.6)) if tier != "simple" else 0.0
            tier_mult = {"simple": 0.45, "standard": 1.0, "complex": 2.2}[tier]
            effective_ref = max(400.0, ref_tokens * tier_mult + prompt_scope_bonus)
            cost_factor = round(_clamp((100.0 * effective_tokens) / (2.0 * effective_ref), 0.0, 100.0))
            eff_score = round(_clamp(100.0 - cost_factor, 0.0, 100.0))

            if tier == "simple":
                raw_wa, raw_wp, raw_we = 0.45, 0.40, 0.15
                profile_label = "Quick Q&A"
            elif tier == "complex":
                raw_wa, raw_wp, raw_we = 0.75, 0.15, 0.10
                profile_label = "Deep / Tool-Assisted"
            else:
                raw_wa = self.valves.w_accuracy
                raw_wp = self.valves.w_performance
                raw_we = self.valves.w_efficiency
                profile_label = "Standard Task"
        else:
            s_ttft = _clamp(100.0 - ttft_ms / 50.0, 0.0, 100.0)
            s_tps = _clamp((decode_tps / 50.0) * 100.0, 0.0, 100.0)
            s_chunks = _clamp(chunk_tps * 2.0, 0.0, 100.0) if streaming else s_tps
            tool_penalty = min(20.0, tool_calls * 5.0)
            perf_score = round(_clamp(0.40 * s_ttft + 0.45 * s_tps + 0.15 * s_chunks - tool_penalty, 0.0, 100.0))

            cost_factor = round(_clamp((100.0 * total_tokens) / (2.0 * ref_tokens), 0.0, 100.0))
            eff_score = round(_clamp(100.0 - cost_factor, 0.0, 100.0))

            expected_total_s = 0.0
            speed_ratio = 1.0
            raw_wa = self.valves.w_accuracy
            raw_wp = self.valves.w_performance
            raw_we = self.valves.w_efficiency
            profile_label = "Fixed Baseline"

        w_sum = max(0.0001, raw_wa + raw_wp + raw_we)
        n_a = raw_wa / w_sum
        n_p = raw_wp / w_sum
        n_e = raw_we / w_sum

        verdict_score = round(_clamp(n_a * acc_score + n_p * perf_score + n_e * eff_score, 0.0, 100.0), 1)

        accuracy_gate_failed = acc_score < self.valves.min_accuracy_floor
        if accuracy_gate_failed:
            verdict_label = "NOT WORTH USING"
        elif verdict_score >= self.valves.threshold_worth:
            verdict_label = "WORTH USING"
        elif verdict_score >= self.valves.threshold_marginal:
            verdict_label = "MARGINAL"
        else:
            verdict_label = "NOT WORTH USING"

        return {
            "A": acc_score,
            "P": perf_score,
            "C": cost_factor,
            "E": eff_score,
            "V": verdict_score,
            "n_a": n_a,
            "n_p": n_p,
            "n_e": n_e,
            "verdict_label": verdict_label,
            "accuracy_gate_failed": accuracy_gate_failed,
            "chunk_tps": chunk_tps,
            "tier": tier,
            "profile_label": profile_label,
            "factors": wl["factors"],
            "expected_total_s": round(expected_total_s, 1),
            "speed_ratio": round(speed_ratio, 2),
        }

    async def _call_judge(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        base = self.valves.judge_api_url.strip().rstrip("/")
        if not base:
            raise ValueError("Judge API URL is empty. Configure it in AMBS Action Valves.")
        primary_model = self.valves.judge_model.strip()
        if not primary_model:
            raise ValueError("Judge model is empty. Configure it in AMBS Action Valves.")

        candidate_models: list[str] = [primary_model]
        for extra in self.valves.fallback_judge_models.split(","):
            m = extra.strip()
            if m and m not in candidate_models:
                candidate_models.append(m)

        endpoint, _ = _resolve_openai_urls(base)

        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "OpenWebUI-AMBS/1.1",
        }
        if self.valves.judge_api_key.strip():
            headers["Authorization"] = f"Bearer {self.valves.judge_api_key.strip()}"

        proxy_url = _normalize_proxy_url(self.valves.proxy_url)

        is_groq = "api.groq.com" in endpoint.lower()
        web_context = ""
        if self.valves.enable_web_search and not is_groq:
            web_context = await _fetch_web_search_context(
                str(snapshot.get("user_prompt") or ""),
                proxy_url=proxy_url,
            )

        user_msg = _build_judge_user_message(snapshot, web_context=web_context)
        last_err: Optional[Exception] = None

        timeout_cfg = httpx.Timeout(float(self.valves.judge_timeout_seconds), connect=15.0)
        async with _build_async_client(timeout_cfg, proxy_url) as client:
            for model_id in candidate_models:
                include_reasoning = bool(self.valves.reasoning_effort.strip())
                include_search = self.valves.enable_web_search and is_groq
                for attempt in range(2):
                    payload: dict[str, Any] = {
                        "model": model_id,
                        "temperature": 0.0,
                        "messages": [
                            {"role": "system", "content": JUDGE_SYSTEM_PROMPT},
                            {
                                "role": "user",
                                "content": (
                                    user_msg
                                    if attempt == 0
                                    else f"{user_msg}\n\nIMPORTANT: Return ONLY raw JSON with accuracy_score, factuality, completeness, instruction_following, reason."
                                ),
                            },
                        ],
                    }
                    if include_reasoning:
                        payload["reasoning_effort"] = self.valves.reasoning_effort.strip()
                    if include_search:
                        payload["tools"] = [{"type": "browser_search"}]

                    try:
                        resp = await client.post(endpoint, headers=headers, json=payload)
                        if resp.status_code == 400 and (include_reasoning or include_search):
                            if include_search:
                                include_search = False
                                payload.pop("tools", None)
                            if include_reasoning:
                                include_reasoning = False
                                payload.pop("reasoning_effort", None)
                            resp = await client.post(endpoint, headers=headers, json=payload)

                        if resp.status_code == 429 or resp.status_code >= 500:
                            detail = _extract_api_error(resp)
                            last_err = RuntimeError(f"{model_id} HTTP {resp.status_code}: {detail}")
                            if attempt == 0:
                                await asyncio.sleep(1.2)
                            continue
                        if resp.status_code in (401, 403):
                            detail = _extract_api_error(resp)
                            raise ValueError(f"HTTP {resp.status_code}: {detail}")
                        if resp.status_code >= 400:
                            detail = _extract_api_error(resp)
                            last_err = ValueError(f"{model_id} HTTP {resp.status_code}: {detail}")
                            break

                        data = resp.json()
                        choices = data.get("choices")
                        if not isinstance(choices, list) or not choices:
                            raise ValueError(f"{model_id} returned no choices: {str(data)[:180]}")
                        msg = choices[0].get("message") if isinstance(choices[0], dict) else {}
                        raw_content = msg.get("content") if isinstance(msg, dict) else ""
                        content = _extract_text(raw_content)
                        if not content.strip():
                            finish = choices[0].get("finish_reason") if isinstance(choices[0], dict) else None
                            raise ValueError(f"{model_id} returned empty content (finish_reason={finish}).")
                        parsed = _parse_judge_json(content)
                        parsed["used_model"] = model_id
                        return parsed
                    except ValueError as exc:
                        if str(exc).startswith(("HTTP 401", "HTTP 403")):
                            raise
                        last_err = exc
                        continue
                    except (httpx.TimeoutException, httpx.TransportError, json.JSONDecodeError) as exc:
                        last_err = exc
                        if attempt == 0:
                            await asyncio.sleep(0.75)
                        continue

        raise RuntimeError(f"Judge evaluation failed: {_format_exc(last_err)}")

    def _render_error_html(self, error_text: str) -> str:
        endpoint, _ = _resolve_openai_urls(self.valves.judge_api_url or "")
        try:
            proxy_display = _mask_proxy_url(_normalize_proxy_url(self.valves.proxy_url))
        except Exception:
            proxy_display = "(invalid proxy_url)"
        inner = f"""
<div style="border:1px solid rgba(248,113,113,0.45);border-radius:12px;padding:13px 15px;background:#181b22;color:#f1f5f9;width:100%;max-width:640px;box-sizing:border-box;">
  <div style="font-size:14px;font-weight:700;color:#f87171;margin-bottom:5px;">Couldn't Evaluate This Response</div>
  <div style="font-size:13px;line-height:1.45;color:#e2e8f0;margin-bottom:8px;">{html.escape(error_text)}</div>
  <div style="font-size:12px;color:#94a3b8;line-height:1.45;">
    Check <strong>Admin Panel → Functions → AMBS → Valves</strong> (model: <code>{html.escape(self.valves.judge_model)}</code>).
  </div>
  <details style="margin-top:8px;font-size:11px;color:#94a3b8;">
    <summary style="cursor:pointer;user-select:none;">Technical details</summary>
    <div style="margin-top:6px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;display:grid;gap:3px;">
      <div>endpoint={html.escape(endpoint or "(empty)")}</div>
      <div>proxy={html.escape(proxy_display)}</div>
    </div>
  </details>
</div>
"""
        return _wrap_embed_html(inner)

    def _render_card_html(self, snapshot: dict[str, Any], judge: dict[str, Any], scores: dict[str, Any]) -> str:
        label = scores["verdict_label"]
        if label == "WORTH USING":
            display_label = "Worth Using"
            accent = "#4ade80"
            badge_bg = "rgba(74, 222, 128, 0.14)"
            border = "rgba(74, 222, 128, 0.35)"
        elif label == "MARGINAL":
            display_label = "Okay, with caveats"
            accent = "#fbbf24"
            badge_bg = "rgba(251, 191, 36, 0.14)"
            border = "rgba(251, 191, 36, 0.35)"
        else:
            display_label = "Not Recommended"
            accent = "#f87171"
            badge_bg = "rgba(248, 113, 113, 0.14)"
            border = "rgba(248, 113, 113, 0.35)"

        model_name = html.escape(str(snapshot.get("model_name") or snapshot.get("model_id") or "Unknown model"))
        settings_str = html.escape(_format_settings(snapshot.get("settings", {})))
        reason_str = html.escape(str(judge.get("reason") or ""))
        takeaway = html.escape(_human_takeaway(scores, self.valves.threshold_worth, self.valves.threshold_marginal))

        timing = snapshot.get("timing", {})
        stream = snapshot.get("stream", {})
        usage = snapshot.get("usage", {})
        tools = snapshot.get("tools", {})

        ttft_ms = round(float(timing.get("ttft_ms") or 0))
        total_s = float(timing.get("total_ms") or 0) / 1000.0
        decode_tps = float(timing.get("decode_tps") or 0)
        chunks = int(stream.get("chunks") or 0)
        chunk_tps = round(scores["chunk_tps"])
        total_tokens = int(usage.get("total_tokens") or 0)
        prompt_tokens = int(usage.get("prompt_tokens") or 0)
        completion_tokens = int(usage.get("completion_tokens") or 0)
        sys_chars = int(snapshot.get("system_prompt_chars") or 0)
        tool_calls = int(tools.get("tool_calls") or 0)
        streaming_label = "streaming" if stream.get("streaming", True) else "non-streaming"

        assistant_text = str(snapshot.get("assistant_text") or "")
        word_count = len(_strip_reasoning(assistant_text).split()) or len(assistant_text.split())

        speed_line = html.escape(_human_speed_summary(ttft_ms, total_s, scores["P"]))
        length_line = html.escape(_human_length_summary(word_count, scores["E"]))

        factors = scores.get("factors") or []
        profile_label = str(scores.get("profile_label") or "Standard Task")
        weight_pct = f"{round(scores['n_a']*100)}/{round(scores['n_p']*100)}/{round(scores['n_e']*100)}"
        profile_sub = f"{profile_label} · Weights {weight_pct}"
        expected_s = float(scores.get("expected_total_s") or 0.0)
        speed_note_html = ""
        if self.valves.adaptive_fair_scoring and expected_s > 0:
            adj = f"Adjusted for {', '.join(factors)}" if factors else f"Baseline for {profile_label}"
            speed_note_html = (
                f'<div style="font-size:11px;color:#64748b;margin-top:2px;">'
                f'{html.escape(adj)} · fair target ~{expected_s:.1f}s'
                "</div>"
            )

        warnings: list[str] = []
        if stream.get("finish_reason") == "length":
            warnings.append("This reply was cut off early because it hit the maximum length limit.")
        if scores["accuracy_gate_failed"]:
            warnings.append(f"Accuracy scored below your minimum requirement ({self.valves.min_accuracy_floor}/100).")

        warnings_html = ""
        if warnings:
            items = "".join(f"<li>{html.escape(w)}</li>" for w in warnings)
            warnings_html = (
                '<div style="margin-top:10px;padding:8px 10px;border-radius:8px;'
                'background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.28);'
                'color:#fde68a;font-size:12px;line-height:1.4;">'
                f'<ul style="margin:0;padding-left:16px;">{items}</ul></div>'
            )

        formula = (
            f"V = {scores['n_a']:.2f}·{scores['A']} + {scores['n_p']:.2f}·{scores['P']} "
            f"+ {scores['n_e']:.2f}·{scores['E']} = {scores['V']:.1f}"
        )
        usage_note = "estimated" if usage.get("usage_estimated") else "reported"
        judge_display = str(judge.get("used_model") or self.valves.judge_model)
        card_uid = uuid.uuid4().hex[:6]
        overall_int = round(float(scores["V"]))

        inner = f"""
<div style="border:1px solid {border};border-radius:12px;padding:14px 16px;background:#141821;color:#f1f5f9;width:100%;max-width:640px;box-sizing:border-box;">
  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,0.09);">
    <div style="font-size:12px;font-weight:600;color:#94a3b8;">AMBS Review · <span style="color:#e2e8f0;">{model_name}</span></div>
    <div style="font-size:11px;color:#94a3b8;">Checked by {html.escape(judge_display)}</div>
  </div>

  <div style="padding:11px 0;border-bottom:1px solid rgba(255,255,255,0.09);">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
      <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span style="display:inline-block;padding:4px 10px;border-radius:8px;background:{badge_bg};color:{accent};font-size:15px;font-weight:700;">{display_label}</span>
        <span style="display:inline-block;padding:3px 8px;border-radius:6px;background:rgba(148,163,184,0.12);color:#cbd5e1;font-size:11px;font-weight:600;">{html.escape(profile_label)}</span>
      </div>
      <div style="display:inline-flex;align-items:center;gap:8px;">
        <span style="font-size:17px;font-weight:700;color:#f8fafc;font-variant-numeric:tabular-nums;">{overall_int}/100</span>
        {_stars_html(scores['V'], size=17, uid=f'ov-{card_uid}')}
      </div>
    </div>
    <div style="font-size:12.5px;color:#cbd5e1;margin-top:6px;line-height:1.4;">{takeaway}</div>
  </div>

  <div style="display:grid;gap:11px;padding:11px 0 2px;font-size:13px;">
    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong style="color:#f8fafc;">Answer Quality</strong>
        <span style="display:inline-flex;align-items:center;gap:7px;font-variant-numeric:tabular-nums;color:#f8fafc;font-size:12.5px;">
          <strong>{scores['A']}/100</strong>
          {_stars_html(scores['A'], size=13, uid=f'aq-{card_uid}')}
        </span>
      </div>
      {_bar_html(scores['A'], '#60a5fa')}
      <div style="font-size:11.5px;color:#94a3b8;margin-top:5px;">
        Accurate: {judge['factuality']}% · Complete: {judge['completeness']}% · Followed prompt: {judge['instruction_following']}%
      </div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:3px;line-height:1.4;">{reason_str}</div>
    </div>

    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong style="color:#f8fafc;">Speed</strong>
        <span style="display:inline-flex;align-items:center;gap:7px;font-variant-numeric:tabular-nums;color:#f8fafc;font-size:12.5px;">
          <strong>{scores['P']}/100</strong>
          {_stars_html(scores['P'], size=13, uid=f'sp-{card_uid}')}
        </span>
      </div>
      {_bar_html(scores['P'], '#2dd4bf')}
      <div style="font-size:11.5px;color:#94a3b8;margin-top:5px;">{speed_line}</div>
      {speed_note_html}
    </div>

    <div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong style="color:#f8fafc;">Conciseness</strong>
        <span style="display:inline-flex;align-items:center;gap:7px;font-variant-numeric:tabular-nums;color:#f8fafc;font-size:12.5px;">
          <strong>{scores['E']}/100</strong>
          {_stars_html(scores['E'], size=13, uid=f'cn-{card_uid}')}
        </span>
      </div>
      {_bar_html(scores['E'], '#a78bfa')}
      <div style="font-size:11.5px;color:#94a3b8;margin-top:5px;">{length_line}</div>
    </div>
  </div>

  {warnings_html}

  <details style="margin-top:10px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.09);font-size:11px;color:#94a3b8;">
    <summary style="cursor:pointer;user-select:none;color:#94a3b8;">Technical details</summary>
    <div style="margin-top:6px;display:grid;gap:3px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;line-height:1.4;">
      <div>Profile: {html.escape(profile_sub)} · signals: {html.escape(', '.join(factors) if factors else 'none')}</div>
      <div>Settings: {settings_str or "default"}</div>
      <div>Timing: TTFT {ttft_ms}ms · total {total_s:.2f}s (target {expected_s:.1f}s) · {decode_tps:.1f} tok/s · {chunks} chunks ({chunk_tps}/s) · {tool_calls} tool calls · {streaming_label}</div>
      <div>Tokens: {total_tokens} total ({prompt_tokens} prompt / {completion_tokens} reply, {usage_note}) · sys prompt {sys_chars} chars · C={scores['C']}</div>
      <div>Formula: {html.escape(formula)}</div>
    </div>
  </details>
</div>
"""
        return _wrap_embed_html(inner)

    async def action(
        self,
        body: dict[str, Any],
        __user__: Optional[dict[str, Any]] = None,
        __event_emitter__=None,
        __metadata__: Optional[dict[str, Any]] = None,
        __message_id__: Optional[str] = None,
        __chat_id__: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        req_meta = __metadata__ if isinstance(__metadata__, dict) else {}
        messages = body.get("messages") if isinstance(body.get("messages"), list) else []
        raw_msg_id = (
            body.get("id")
            or __message_id__
            or req_meta.get("message_id")
            or body.get("message_id")
            or ""
        )

        target_msg = next(
            (
                m
                for m in reversed(messages)
                if isinstance(m, dict)
                and (
                    (raw_msg_id and str(m.get("id") or "") == str(raw_msg_id))
                    or (not raw_msg_id and m.get("role") == "assistant")
                )
            ),
            {},
        )
        if not target_msg:
            target_msg = next(
                (m for m in reversed(messages) if isinstance(m, dict) and m.get("role") == "assistant"),
                {},
            )

        if not raw_msg_id:
            raw_msg_id = target_msg.get("id") or ""

        safe_id = _sanitize_id(str(raw_msg_id))
        chat_id = str(__chat_id__ or body.get("chat_id") or req_meta.get("chat_id") or "")
        assistant_text = _extract_text(target_msg.get("content"))

        candidate_paths: list[str] = []
        if safe_id:
            candidate_paths.append(os.path.join(self.valves.snapshot_dir, f"{safe_id}.json"))
        if assistant_text.strip():
            fp_chat = _text_fingerprint(chat_id, assistant_text)
            candidate_paths.append(os.path.join(self.valves.snapshot_dir, f"fp_{fp_chat}.json"))
            if chat_id:
                fp_no_chat = _text_fingerprint("", assistant_text)
                candidate_paths.append(os.path.join(self.valves.snapshot_dir, f"fp_{fp_no_chat}.json"))

        snapshot_path = next((p for p in candidate_paths if os.path.isfile(p)), "")
        if not snapshot_path:
            existing_count = 0
            if os.path.isdir(self.valves.snapshot_dir):
                existing_count = len([f for f in os.listdir(self.valves.snapshot_dir) if f.endswith(".json")])
            await self._emit_notice(
                __event_emitter__,
                "warning",
                f"No AMBS telemetry snapshot found for message '{safe_id or 'unknown'}' ({existing_count} snapshots in {self.valves.snapshot_dir}). Ensure AMBS Filter is enabled globally and generate a new response.",
            )
            return body

        try:
            with open(snapshot_path, "r", encoding="utf-8") as f:
                snapshot = json.load(f)
        except (OSError, json.JSONDecodeError) as exc:
            await self._emit_notice(__event_emitter__, "error", f"Failed to read AMBS snapshot: {exc}")
            return body

        cached = snapshot.get("cached_judge")
        judge_result: Optional[dict[str, Any]] = None
        if (
            isinstance(cached, dict)
            and cached.get("judge_model") == self.valves.judge_model.strip()
            and cached.get("judge_version") == 2
            and isinstance(cached.get("result"), dict)
        ):
            judge_result = cached["result"]
        else:
            await self._emit_status(__event_emitter__, f"Scoring accuracy with {self.valves.judge_model}...", done=False)
            try:
                judge_result = await self._call_judge(snapshot)
                snapshot["cached_judge"] = {
                    "judge_model": self.valves.judge_model.strip(),
                    "judge_version": 2,
                    "result": judge_result,
                }
                tmp_path = f"{snapshot_path}.{uuid.uuid4().hex[:6]}.tmp"
                with open(tmp_path, "w", encoding="utf-8") as f:
                    json.dump(snapshot, f, ensure_ascii=False)
                os.replace(tmp_path, snapshot_path)
            except Exception as exc:
                err_msg = str(exc) or repr(exc)
                short_err = err_msg[:180]
                await self._emit_status(__event_emitter__, f"AMBS scoring failed: {short_err}", done=True)
                await self._emit_notice(__event_emitter__, "error", err_msg)
                if __event_emitter__:
                    await __event_emitter__(
                        {
                            "type": "embeds",
                            "data": {
                                "embeds": [self._render_error_html(err_msg)],
                                "replace": True,
                            },
                        }
                    )
                return body

        scores = self._compute_scores(snapshot, judge_result)
        card_html = self._render_card_html(snapshot, judge_result, scores)

        if __event_emitter__:
            await __event_emitter__(
                {
                    "type": "embeds",
                    "data": {
                        "embeds": [card_html],
                        "replace": True,
                    },
                }
            )
            friendly = {
                "WORTH USING": "Worth Using",
                "MARGINAL": "Okay, with caveats",
            }.get(scores["verdict_label"], "Not Recommended")
            await self._emit_status(__event_emitter__, f"AMBS Review: {friendly} ({scores['V']:.1f}/100)", done=True)
            await self._emit_notice(__event_emitter__, "success", f"AMBS Review: {friendly} ({scores['V']:.1f}/100)")

        return body
