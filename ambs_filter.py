"""
title: AMBS Filter
author: mobcer
version: 1.2.0
description: Silently captures Open WebUI model settings, local stream telemetry, token usage, and workload signals (RAG/tools/thinking) for fair AMBS evaluation.
required_open_webui_version: 0.14.0
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
import uuid
from typing import Any, Optional

from pydantic import BaseModel, Field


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


def _estimate_tokens(text: str) -> int:
    stripped = text.strip()
    if not stripped:
        return 0
    return max(1, round(len(stripped) / 4))


def _sanitize_id(raw_id: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_.-]", "", raw_id.strip())
    return cleaned or f"msg_{uuid.uuid4().hex[:12]}"


def _strip_reasoning(text: str) -> str:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    cleaned = re.sub(r"<details[^>]*>[\s\S]*?</details>", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _reasoning_chars(text: str) -> int:
    total = 0
    for m in re.finditer(r"<think>[\s\S]*?</think>", text, flags=re.IGNORECASE):
        total += len(m.group(0))
    for m in re.finditer(r"<details[^>]*>[\s\S]*?</details>", text, flags=re.IGNORECASE):
        total += len(m.group(0))
    return total


def _text_fingerprint(chat_id: str, assistant_text: str) -> str:
    normalized = _strip_reasoning(assistant_text)[:400]
    payload = f"{chat_id}:{normalized}"
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]


class Filter:
    class Valves(BaseModel):
        enabled: bool = Field(
            default=True,
            description="Enable or disable AMBS telemetry capture.",
        )
        priority: int = Field(
            default=100,
            description="Filter execution order (higher runs later in outlet).",
        )
        snapshot_dir: str = Field(
            default="/tmp/ambs",
            description="Directory inside the Open WebUI container where snapshot JSON files are stored.",
        )
        snapshot_ttl_seconds: int = Field(
            default=86400,
            ge=60,
            description="How long snapshot files are retained (in seconds) before cleanup.",
        )
        debug: bool = Field(
            default=False,
            description="Print concise telemetry capture logs to the Open WebUI server console.",
        )

    def __init__(self) -> None:
        self.valves = self.Valves()
        self._state: dict[str, dict[str, Any]] = {}

    def _sweep_stale_state(self, now_perf: float, max_age_seconds: float = 300.0) -> None:
        expired = [
            rid
            for rid, rec in self._state.items()
            if (now_perf - rec.get("inlet_perf", now_perf)) > max_age_seconds
        ]
        for rid in expired:
            self._state.pop(rid, None)

    def _sweep_expired_files(self, now_wall: float) -> None:
        try:
            if not os.path.isdir(self.valves.snapshot_dir):
                return
            ttl = max(60, int(self.valves.snapshot_ttl_seconds))
            for fname in os.listdir(self.valves.snapshot_dir):
                if not fname.endswith(".json"):
                    continue
                fpath = os.path.join(self.valves.snapshot_dir, fname)
                try:
                    if (now_wall - os.path.getmtime(fpath)) > ttl:
                        os.remove(fpath)
                except OSError:
                    pass
        except OSError:
            pass

    def _extract_settings(self, body: dict[str, Any], model_info: Optional[dict[str, Any]]) -> dict[str, Any]:
        options = body.get("options") if isinstance(body.get("options"), dict) else {}
        params = body.get("params") if isinstance(body.get("params"), dict) else {}
        model_params = (
            model_info.get("info", {}).get("params", {})
            if isinstance(model_info, dict) and isinstance(model_info.get("info"), dict)
            else {}
        )
        if not isinstance(model_params, dict):
            model_params = {}

        def pick(*keys: str) -> Any:
            for source in (options, params, body, model_params):
                for key in keys:
                    if key in source and source[key] is not None:
                        return source[key]
            return None

        return {
            "temperature": pick("temperature"),
            "top_p": pick("top_p"),
            "top_k": pick("top_k"),
            "num_ctx": pick("num_ctx"),
            "max_tokens": pick("max_tokens", "num_predict"),
            "repeat_penalty": pick("repeat_penalty"),
            "seed": pick("seed"),
        }

    def _find_record(
        self,
        rid: Optional[str],
        chat_id: str,
        message_id: str,
        model_id: str,
        user_prompt: str,
        pop: bool = False,
    ) -> Optional[dict[str, Any]]:
        candidates: list[str] = []
        if rid:
            candidates.append(rid)
        if chat_id and message_id:
            candidates.append(f"{chat_id}:{message_id}")
        if model_id and user_prompt:
            prompt_hash = hashlib.sha256(f"{model_id}:{user_prompt[:200]}".encode("utf-8")).hexdigest()[:12]
            candidates.append(f"mu:{prompt_hash}")

        matched_key: Optional[str] = None
        for key in candidates:
            if key in self._state:
                matched_key = key
                break

        if not matched_key and chat_id:
            # Fallback to the newest active record in this chat
            chat_matches = [
                (k, v.get("inlet_perf", 0.0))
                for k, v in self._state.items()
                if v.get("chat_id") == chat_id
            ]
            if chat_matches:
                chat_matches.sort(key=lambda pair: pair[1], reverse=True)
                matched_key = chat_matches[0][0]

        if not matched_key and not rid and len(self._state) == 1:
            matched_key = next(iter(self._state.keys()))

        if not matched_key:
            return None

        if pop:
            rec = self._state.pop(matched_key, None)
            # Clean any alias keys pointing to the same record object
            if rec is not None:
                alias_keys = [k for k, v in self._state.items() if v is rec]
                for ak in alias_keys:
                    self._state.pop(ak, None)
            return rec
        return self._state.get(matched_key)

    async def inlet(
        self,
        body: dict[str, Any],
        __user__: Optional[dict[str, Any]] = None,
        __metadata__: Optional[dict[str, Any]] = None,
        __model__: Optional[dict[str, Any]] = None,
        __message_id__: Optional[str] = None,
        __chat_id__: Optional[str] = None,
    ) -> dict[str, Any]:
        if not self.valves.enabled:
            return body

        now_perf = time.perf_counter()
        self._sweep_stale_state(now_perf)

        meta = body.get("metadata") if isinstance(body.get("metadata"), dict) else {}
        req_meta = __metadata__ if isinstance(__metadata__, dict) else {}

        chat_id = str(__chat_id__ or req_meta.get("chat_id") or meta.get("chat_id") or body.get("chat_id") or "")
        message_id = str(__message_id__ or req_meta.get("message_id") or meta.get("message_id") or "")

        messages = body.get("messages") if isinstance(body.get("messages"), list) else []
        user_messages = [m for m in messages if isinstance(m, dict) and m.get("role") == "user"]
        user_prompt = _extract_text(user_messages[-1].get("content")) if user_messages else ""

        system_messages = [m for m in messages if isinstance(m, dict) and m.get("role") == "system"]
        system_prompt_chars = sum(len(_extract_text(m.get("content"))) for m in system_messages)
        total_prompt_chars = sum(
            len(_extract_text(m.get("content")))
            for m in messages
            if isinstance(m, dict)
        )

        features_raw = req_meta.get("features") or meta.get("features") or body.get("features") or {}
        features = features_raw if isinstance(features_raw, dict) else {}
        files_raw = req_meta.get("files") or meta.get("files") or body.get("files") or []
        files_count = len(files_raw) if isinstance(files_raw, list) else 0
        has_tools_schema = bool(body.get("tools"))

        non_system = [
            {
                "role": str(m.get("role", "")),
                "content": _extract_text(m.get("content")),
            }
            for m in messages
            if isinstance(m, dict) and m.get("role") in ("user", "assistant")
        ]
        prior_turns = non_system[:-1][-4:] if len(non_system) > 1 else []
        context_messages: list[dict[str, str]] = []
        char_budget = 4000
        for turn in reversed(prior_turns):
            text = turn["content"]
            if not text:
                continue
            if len(text) > char_budget:
                text = text[-char_budget:]
            char_budget -= len(text)
            context_messages.insert(0, {"role": turn["role"], "content": text})
            if char_budget <= 0:
                break

        model_id = str(body.get("model") or (__model__ or {}).get("id") or "unknown")
        model_name = str((__model__ or {}).get("name") or model_id)

        if chat_id and message_id:
            rid = f"{chat_id}:{message_id}"
        else:
            digest = hashlib.sha256(f"{model_id}:{user_prompt[:200]}:{now_perf}".encode("utf-8")).hexdigest()[:12]
            rid = f"req:{digest}"

        if isinstance(body.get("metadata"), dict):
            body["metadata"]["_ambs_rid"] = rid
        else:
            body["metadata"] = {"_ambs_rid": rid}

        if isinstance(__metadata__, dict):
            __metadata__["_ambs_rid"] = rid

        record = {
            "inlet_perf": now_perf,
            "first_token_perf": None,
            "streaming": False,
            "chat_id": chat_id,
            "message_id": message_id,
            "model_id": model_id,
            "model_name": model_name,
            "settings": self._extract_settings(body, __model__),
            "system_prompt_chars": system_prompt_chars,
            "total_prompt_chars": total_prompt_chars,
            "context_messages": context_messages,
            "user_prompt": user_prompt,
            "chunks": 0,
            "content_chunks": 0,
            "reasoning_chunks": 0,
            "tool_calls": 0,
            "files_count": files_count,
            "web_search_enabled": bool(features.get("web_search", False)),
            "has_tools_schema": has_tools_schema,
            "finish_reason": None,
            "usage": {
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
            },
        }

        self._state[rid] = record
        if model_id and user_prompt:
            mu_hash = hashlib.sha256(f"{model_id}:{user_prompt[:200]}".encode("utf-8")).hexdigest()[:12]
            self._state[f"mu:{mu_hash}"] = record

        if self.valves.debug:
            print(f"[AMBS Filter] inlet rid={rid} chat_id={chat_id} msg_id={message_id} model={model_id}")

        return body

    async def stream(
        self,
        event: dict[str, Any],
        __metadata__: Optional[dict[str, Any]] = None,
        __message_id__: Optional[str] = None,
        __chat_id__: Optional[str] = None,
    ) -> dict[str, Any]:
        if not self.valves.enabled or not isinstance(event, dict):
            return event

        req_meta = __metadata__ if isinstance(__metadata__, dict) else {}
        rid = req_meta.get("_ambs_rid")
        chat_id = str(__chat_id__ or req_meta.get("chat_id") or "")
        message_id = str(__message_id__ or req_meta.get("message_id") or "")

        rec = self._find_record(rid, chat_id, message_id, "", "", pop=False)
        if not rec:
            return event

        if rec["first_token_perf"] is None:
            rec["first_token_perf"] = time.perf_counter()
        rec["streaming"] = True
        rec["chunks"] += 1

        choices = event.get("choices")
        if isinstance(choices, list):
            for choice in choices:
                if not isinstance(choice, dict):
                    continue
                delta = choice.get("delta")
                if isinstance(delta, dict):
                    if delta.get("content"):
                        rec["content_chunks"] += 1
                    if delta.get("reasoning_content") or delta.get("reasoning"):
                        rec["reasoning_chunks"] = int(rec.get("reasoning_chunks") or 0) + 1
                    if isinstance(delta.get("tool_calls"), list):
                        rec["tool_calls"] += len(delta["tool_calls"])
                if choice.get("finish_reason"):
                    rec["finish_reason"] = str(choice["finish_reason"])

        ollama_msg = event.get("message")
        if isinstance(ollama_msg, dict):
            if ollama_msg.get("content"):
                rec["content_chunks"] += 1
            if ollama_msg.get("thinking"):
                rec["reasoning_chunks"] = int(rec.get("reasoning_chunks") or 0) + 1
        if event.get("done_reason"):
            rec["finish_reason"] = str(event["done_reason"])
        if isinstance(event.get("eval_count"), int):
            rec["usage"]["completion_tokens"] = event["eval_count"]
        if isinstance(event.get("prompt_eval_count"), int):
            rec["usage"]["prompt_tokens"] = event["prompt_eval_count"]

        usage = event.get("usage")
        if isinstance(usage, dict):
            for k in ("prompt_tokens", "completion_tokens", "total_tokens"):
                val = usage.get(k)
                if isinstance(val, int) and val > 0:
                    rec["usage"][k] = val

        return event

    async def outlet(
        self,
        body: dict[str, Any],
        __user__: Optional[dict[str, Any]] = None,
        __metadata__: Optional[dict[str, Any]] = None,
        __message_id__: Optional[str] = None,
        __chat_id__: Optional[str] = None,
    ) -> dict[str, Any]:
        if not self.valves.enabled:
            return body

        meta = body.get("metadata") if isinstance(body.get("metadata"), dict) else {}
        req_meta = __metadata__ if isinstance(__metadata__, dict) else {}

        rid = req_meta.get("_ambs_rid") or meta.get("_ambs_rid")
        chat_id = str(__chat_id__ or req_meta.get("chat_id") or meta.get("chat_id") or body.get("chat_id") or "")
        msg_id_hint = str(__message_id__ or req_meta.get("message_id") or meta.get("message_id") or "")
        model_id = str(body.get("model") or "")

        messages = body.get("messages") if isinstance(body.get("messages"), list) else []
        user_msgs = [m for m in messages if isinstance(m, dict) and m.get("role") == "user"]
        user_prompt_hint = _extract_text(user_msgs[-1].get("content")) if user_msgs else ""

        rec = self._find_record(rid, chat_id, msg_id_hint, model_id, user_prompt_hint, pop=True)
        now_perf = time.perf_counter()
        now_wall = time.time()

        assistant_msgs = [m for m in messages if isinstance(m, dict) and m.get("role") == "assistant"]
        last_assistant = assistant_msgs[-1] if assistant_msgs else {}
        assistant_text = _extract_text(last_assistant.get("content"))

        if rec is None:
            # Fallback record if outlet ran without matching inlet state
            rec = {
                "inlet_perf": now_perf,
                "first_token_perf": None,
                "streaming": False,
                "chat_id": chat_id,
                "message_id": msg_id_hint,
                "model_id": model_id or "unknown",
                "model_name": model_id or "unknown",
                "settings": self._extract_settings(body, None),
                "system_prompt_chars": 0,
                "total_prompt_chars": len(user_prompt_hint),
                "context_messages": [],
                "user_prompt": user_prompt_hint,
                "chunks": 0,
                "content_chunks": 0,
                "reasoning_chunks": 0,
                "tool_calls": 0,
                "files_count": 0,
                "web_search_enabled": False,
                "has_tools_schema": False,
                "finish_reason": None,
                "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
            }

        total_ms = max(1.0, (now_perf - rec["inlet_perf"]) * 1000.0)
        if rec["first_token_perf"] is not None:
            ttft_ms = max(1.0, (rec["first_token_perf"] - rec["inlet_perf"]) * 1000.0)
            streaming = True
        else:
            ttft_ms = total_ms
            streaming = False

        msg_usage = last_assistant.get("usage") if isinstance(last_assistant.get("usage"), dict) else {}
        msg_info = last_assistant.get("info") if isinstance(last_assistant.get("info"), dict) else {}

        prompt_tokens = int(
            rec["usage"].get("prompt_tokens")
            or msg_usage.get("prompt_tokens")
            or msg_info.get("prompt_eval_count")
            or 0
        )
        completion_tokens = int(
            rec["usage"].get("completion_tokens")
            or msg_usage.get("completion_tokens")
            or msg_info.get("eval_count")
            or 0
        )
        total_tokens = int(
            rec["usage"].get("total_tokens")
            or msg_usage.get("total_tokens")
            or (prompt_tokens + completion_tokens)
        )

        usage_estimated = False
        if completion_tokens <= 0 and total_tokens <= 0:
            usage_estimated = True
            prompt_tokens = _estimate_tokens(rec["user_prompt"])
            completion_tokens = _estimate_tokens(assistant_text)
            total_tokens = prompt_tokens + completion_tokens
        elif total_tokens <= 0:
            total_tokens = prompt_tokens + completion_tokens

        decode_ms = max(1.0, total_ms - ttft_ms) if streaming else total_ms
        decode_tps = round(completion_tokens / (decode_ms / 1000.0), 2) if completion_tokens > 0 else 0.0

        sources_raw = (
            last_assistant.get("sources")
            or meta.get("sources")
            or req_meta.get("sources")
            or last_assistant.get("citations")
            or []
        )
        sources_count = len(sources_raw) if isinstance(sources_raw, list) else 0
        reasoning_chars = _reasoning_chars(assistant_text)
        visible_chars = len(_strip_reasoning(assistant_text))

        resolved_chat_id = str(chat_id or rec["chat_id"] or "")
        message_id = str(
            __message_id__
            or req_meta.get("message_id")
            or meta.get("message_id")
            or last_assistant.get("id")
            or body.get("id")
            or rec["message_id"]
            or uuid.uuid4().hex
        )
        safe_message_id = _sanitize_id(message_id)

        snapshot = {
            "schema_version": 3,
            "captured_at": round(now_wall, 3),
            "message_id": safe_message_id,
            "chat_id": resolved_chat_id,
            "model_id": rec["model_id"],
            "model_name": rec["model_name"],
            "settings": rec["settings"],
            "system_prompt_chars": rec["system_prompt_chars"],
            "context_messages": rec["context_messages"],
            "user_prompt": rec["user_prompt"],
            "assistant_text": assistant_text,
            "timing": {
                "ttft_ms": round(ttft_ms, 1),
                "total_ms": round(total_ms, 1),
                "decode_ms": round(decode_ms, 1),
                "decode_tps": decode_tps,
            },
            "stream": {
                "streaming": streaming,
                "chunks": rec["chunks"],
                "content_chunks": rec["content_chunks"],
                "reasoning_chunks": int(rec.get("reasoning_chunks") or 0),
                "finish_reason": rec["finish_reason"],
            },
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": total_tokens,
                "usage_estimated": usage_estimated,
            },
            "tools": {
                "tool_calls": rec["tool_calls"],
            },
            "workload": {
                "total_prompt_chars": int(rec.get("total_prompt_chars") or 0),
                "files_count": int(rec.get("files_count") or 0),
                "sources_count": sources_count,
                "web_search_enabled": bool(rec.get("web_search_enabled", False)),
                "has_tools_schema": bool(rec.get("has_tools_schema", False)),
                "reasoning_chars": reasoning_chars,
                "visible_chars": visible_chars,
            },
            "cached_judge": None,
        }

        try:
            os.makedirs(self.valves.snapshot_dir, exist_ok=True)
            final_path = os.path.join(self.valves.snapshot_dir, f"{safe_message_id}.json")
            tmp_path = f"{final_path}.{uuid.uuid4().hex[:6]}.tmp"
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(snapshot, f, ensure_ascii=False)
            os.replace(tmp_path, final_path)

            # Secondary content-fingerprint lookup file in case Open WebUI assigns a different UI message UUID
            if assistant_text.strip():
                fp = _text_fingerprint(resolved_chat_id, assistant_text)
                fp_path = os.path.join(self.valves.snapshot_dir, f"fp_{fp}.json")
                fp_tmp = f"{fp_path}.{uuid.uuid4().hex[:6]}.tmp"
                with open(fp_tmp, "w", encoding="utf-8") as f:
                    json.dump(snapshot, f, ensure_ascii=False)
                os.replace(fp_tmp, fp_path)

            self._sweep_expired_files(now_wall)
            if self.valves.debug:
                print(
                    f"[AMBS Filter] saved {final_path} | model={rec['model_id']} "
                    f"ttft={snapshot['timing']['ttft_ms']}ms total={snapshot['timing']['total_ms']}ms "
                    f"tps={decode_tps} tokens={total_tokens} estimated={usage_estimated}"
                )
        except OSError as exc:
            if self.valves.debug:
                print(f"[AMBS Filter] failed to write snapshot for {safe_message_id}: {exc}")

        return body
