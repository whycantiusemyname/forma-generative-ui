"""Wire formats for streaming Forma generations. No network I/O in this module."""
import json
from urllib.request import Request

from . import web_search
from .attachments import to_model_parts


def build_request(api, prompt, turns, effort, web_mode="auto", attachments=None):
    provider = api.provider
    if not api.key and provider != "ollama":
        raise RuntimeError(f"Missing {api.key_variable}")
    headers = {"Accept": "text/event-stream", "Content-Type": "application/json"}
    parts = to_model_parts(attachments or (), provider)
    responses = provider in {"openai", "deepseek"}
    user_indices = [i for i, turn in enumerate(turns) if turn["role"] == "user"]
    attach_index = user_indices[-1] if user_indices else -1
    messages = []
    for index, turn in enumerate(turns):
        role, content = turn["role"], turn["content"]
        extra = parts if index == attach_index else []
        if provider == "gemini":
            mapped = "model" if role == "assistant" else "user"
            messages.append({"role": mapped, "parts": [{"text": content}, *extra]})
        else:
            if provider == "anthropic" and role == "developer":
                mapped = "user"
            elif provider == "ollama" and role == "developer":
                mapped = "system"
            else:
                mapped = role
            if extra:
                block_type = "input_text" if responses else "text"
                messages.append({"role": mapped, "content": [{"type": block_type, "text": content}, *extra]})
            else:
                messages.append({"role": mapped, "content": content})
    if parts and attach_index < 0:
        messages.append({"role": "user", "parts" if provider == "gemini" else "content": parts})
    if responses:
        output_budget = {"low": 12000, "medium": 20000, "high": 32000}.get(effort, 16000)
        body = {"model": api.model, "store": False, "stream": True, "input": messages,
                "instructions": prompt + "\n" + web_search.guidance(web_mode),
                "reasoning": {"effort": "high" if provider == "deepseek" and effort == "medium" else effort},
                "max_output_tokens": output_budget, **web_search.request_options(api, web_mode)}
    elif provider == "anthropic":
        headers.update({"x-api-key": api.key, "anthropic-version": "2023-06-01"})
        body = {"model": api.model, "system": prompt, "messages": messages,
                "max_tokens": 16000, "stream": True}
    elif provider == "gemini":
        headers["x-goog-api-key"] = api.key
        body = {"systemInstruction": {"parts": [{"text": prompt}]}, "contents": messages}
    else:
        body = {"model": api.model, "messages": [{"role": "system", "content": prompt}, *messages],
                "stream": True, "stream_options": {"include_usage": True}}
    if api.key and (responses or provider == "ollama"):
        headers["Authorization"] = "Bearer " + api.key
    return Request(api.endpoint, headers=headers, data=json.dumps(body).encode("utf-8"))


def _events(provider, name, packet):
    """A final Gemini packet can contain both text and a finish reason."""
    if packet == "[DONE]":
        yield {"type": "completed"}
        return
    if not isinstance(packet, dict):
        return
    name = packet.get("type") or name
    error = packet.get("error")
    if error is not None or name in {"error", "response.failed", "response.incomplete"}:
        detail = error or packet.get("response", {}).get("error") or packet
        message = detail.get("message") if isinstance(detail, dict) else detail
        yield {"type": "error", "message": str(message or name or "Provider error")}
        return
    text = None
    done = False
    tokens = None
    if provider in {"openai", "deepseek"}:
        if name == "response.output_text.delta":
            text = packet.get("delta")
        done = name == "response.completed"
        tokens = (packet.get("response", {}).get("usage") or {}).get("input_tokens")
    elif provider == "anthropic":
        if name == "content_block_delta":
            text = packet.get("delta", {}).get("text")
        done = name == "message_stop"
        tokens = (packet.get("message", {}).get("usage") or packet.get("usage") or {}).get("input_tokens")
    elif provider == "gemini":
        candidate = next(iter(packet.get("candidates", [])), {})
        reason = candidate.get("finishReason") or packet.get("promptFeedback", {}).get("blockReason")
        if reason and reason != "STOP":
            yield {"type": "error", "message": str(reason)}
            return
        text = "".join(p.get("text", "") for p in candidate.get("content", {}).get("parts", [])
                       if not p.get("thought"))
        done = bool(reason)
        tokens = packet.get("usageMetadata", {}).get("promptTokenCount")
    elif provider == "ollama":
        choice = next(iter(packet.get("choices", [])), {})
        text = choice.get("delta", {}).get("content")
        done = bool(choice.get("finish_reason") or packet.get("usage"))
        tokens = (packet.get("usage") or {}).get("prompt_tokens")
    if isinstance(text, str) and text:
        yield {"type": "delta", "text": text}
    if done:
        event = {"type": "completed"}
        if type(tokens) is int:
            event["input_tokens"] = tokens
        yield event


def normalize_sse_event(provider, event_name, packet):
    """Single-event convenience. For whole generations use normalize_stream."""
    return next(_events(provider, event_name, packet), {"type": "ignore"})


def normalize_stream(provider, packets):
    """Normalize (event_name, decoded_packet) pairs, retaining usage across packets."""
    tokens = None
    completed = False
    for name, packet in packets:
        if provider == "anthropic" and isinstance(packet, dict):
            usage = packet.get("message", {}).get("usage") or packet.get("usage") or {}
            tokens = usage.get("input_tokens", tokens)
        for event in _events(provider, name, packet):
            if event["type"] == "completed":
                completed = True
                tokens = event.get("input_tokens", tokens)
            else:
                yield event
                if event["type"] == "error":
                    return
    if completed:
        yield {"type": "completed", **({"input_tokens": tokens} if type(tokens) is int else {})}
