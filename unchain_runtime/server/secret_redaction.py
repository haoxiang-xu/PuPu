"""Secret redaction helpers shared by vault-backed sinks."""

from __future__ import annotations

import base64
import json
import math
import re
import string
import urllib.parse
from collections import deque
from collections.abc import Iterable, Iterator
from heapq import merge
from typing import Any, Mapping, Sequence


REDACTION_MARKER = "[REDACTED]"
_ASCII_LOWER = str.maketrans(string.ascii_uppercase, string.ascii_lowercase)


def _secret_encodings(plaintext: str) -> tuple[str, ...]:
    raw = plaintext.encode("utf-8")
    quoted = urllib.parse.quote(plaintext, safe="")
    quoted_plus = urllib.parse.quote_plus(plaintext, safe="")
    fully_percent_encoded = "".join(f"%{byte:02X}" for byte in raw)
    variants = {
        plaintext,
        json.dumps(plaintext, ensure_ascii=False)[1:-1],
        json.dumps(plaintext, ensure_ascii=True)[1:-1],
        quoted,
        quoted_plus,
        fully_percent_encoded,
        fully_percent_encoded.lower(),
        re.sub(
            r"%[0-9A-Fa-f]{2}",
            lambda match: match.group(0).lower(),
            quoted,
        ),
        re.sub(
            r"%[0-9A-Fa-f]{2}",
            lambda match: match.group(0).lower(),
            quoted_plus,
        ),
        base64.b64encode(raw).decode("ascii"),
        base64.urlsafe_b64encode(raw).decode("ascii"),
        raw.hex(),
        raw.hex().upper(),
    }
    for encoded in tuple(variants):
        if encoded.endswith("="):
            variants.add(encoded.rstrip("="))
    return tuple(sorted((item for item in variants if item), key=len, reverse=True))


def _percent_case_pattern(encoded: str) -> str:
    parts = []
    index = 0
    while index < len(encoded):
        if (
            encoded[index] == "%"
            and index + 2 < len(encoded)
            and all(
                character in "0123456789abcdefABCDEF"
                for character in encoded[index + 1:index + 3]
            )
        ):
            escaped = ["%"]
            for character in encoded[index + 1:index + 3]:
                if character.isalpha():
                    escaped.append(
                        f"[{character.lower()}{character.upper()}]"
                    )
                else:
                    escaped.append(character)
            parts.append("".join(escaped))
            index += 3
            continue
        parts.append(re.escape(encoded[index]))
        index += 1
    return "".join(parts)


def _build_prefix_states(
    variants: Sequence[str],
) -> tuple[list[dict[str, int]], list[int], list[int]]:
    """Represent all prefixes once, with links for the next matching suffix."""
    edges: list[dict[str, int]] = [{}]
    failure = [0]
    depth = [0]
    for variant in variants:
        state = 0
        for character in variant.translate(_ASCII_LOWER):
            following = edges[state].get(character)
            if following is None:
                following = len(edges)
                edges[state][character] = following
                edges.append({})
                failure.append(0)
                depth.append(depth[state] + 1)
            state = following

    active = deque(edges[0].values())
    while active:
        state = active.popleft()
        for character, following in edges[state].items():
            suffix = failure[state]
            while suffix and character not in edges[suffix]:
                suffix = failure[suffix]
            failure[following] = edges[suffix].get(character, 0)
            active.append(following)
    return edges, failure, depth


def _pattern_spans(pattern: re.Pattern[str], value: str) -> Iterator[tuple[int, int]]:
    match = pattern.search(value)
    while match is not None:
        yield match.span()
        match = pattern.search(value, match.start() + 1)


def _literal_spans(variant: str, value: str) -> Iterator[tuple[int, int]]:
    start = value.find(variant)
    while start >= 0:
        yield start, start + len(variant)
        start = value.find(variant, start + 1)


def _overlapping_regions(spans: Iterable[tuple[int, int]]) -> Iterator[tuple[int, int]]:
    active: tuple[int, int] | None = None
    for start, end in spans:
        if active is not None:
            if start < active[1]:
                active = (active[0], max(active[1], end))
                continue
            yield active
        active = (start, end)
    if active is not None:
        yield active


class Redactor:
    def __init__(self, plaintexts: Sequence[str]) -> None:
        text_variants: set[str] = set()
        url_patterns: set[str] = set()
        hex_patterns: set[str] = set()
        for plaintext in plaintexts:
            text_variants.update(_secret_encodings(plaintext))
            hex_patterns.add(re.escape(plaintext.encode("utf-8").hex()))
            url_patterns.add(
                _percent_case_pattern(urllib.parse.quote(plaintext, safe=""))
            )
            url_patterns.add(
                _percent_case_pattern(urllib.parse.quote_plus(plaintext, safe=""))
            )
            url_patterns.add(
                _percent_case_pattern(
                    "".join(
                        f"%{byte:02X}"
                        for byte in plaintext.encode("utf-8")
                    )
                )
            )
        self._text_variants = tuple(
            sorted(text_variants, key=len, reverse=True)
        )
        self._byte_variants = tuple(
            value.encode("utf-8") for value in self._text_variants
        )
        self._text_url_patterns = tuple(
            re.compile(pattern)
            for pattern in sorted(url_patterns, key=len, reverse=True)
            if pattern
        )
        self._byte_url_patterns = tuple(
            re.compile(pattern.encode("ascii"))
            for pattern in sorted(url_patterns, key=len, reverse=True)
            if pattern
        )
        self._text_hex_patterns = tuple(
            re.compile(pattern, re.IGNORECASE)
            for pattern in sorted(hex_patterns, key=len, reverse=True)
            if pattern
        )
        self._byte_hex_patterns = tuple(
            re.compile(pattern.encode("ascii"), re.IGNORECASE)
            for pattern in sorted(hex_patterns, key=len, reverse=True)
            if pattern
        )
        self.max_variant_bytes = max(
            (len(value) for value in self._byte_variants),
            default=0,
        )
        self._prefix_states: tuple[list[dict[str, int]], list[int], list[int]] | None = None
        self._max_variant_chars = max(
            (len(value) for value in self._text_variants),
            default=0,
        )

    @property
    def empty(self) -> bool:
        return not self._text_variants

    def partial_suffix_length(self, value: str) -> int:
        """Length of the longest tail of ``value`` that could begin a secret.

        A streamed producer that redacts chunk by chunk must hold this tail back
        until more text arrives: emitting it would let a value split across two
        chunks pass every per-chunk check. ASCII case is folded conservatively
        for percent and hex encodings. Complete matches count only if they can
        still grow into a longer match.
        """
        if not value or self._max_variant_chars < 2:
            return 0
        if self._prefix_states is None:
            self._prefix_states = _build_prefix_states(self._text_variants)
        edges, failure, depth = self._prefix_states
        state = 0
        for character in value[-(self._max_variant_chars - 1):].translate(_ASCII_LOWER):
            while state and character not in edges[state]:
                state = failure[state]
            state = edges[state].get(character, 0)
        while state and not edges[state]:
            state = failure[state]
        return depth[state]

    def redact_chat_text(self, value: str) -> str:
        return self.redact_chat_prefix(value, final=True)[0]

    def redact_chat_prefix(
        self, value: str, *, covered_prefix: int = 0, final: bool = False,
    ) -> tuple[str, str, int]:
        """Return safe emitted text, undecided raw suffix, and its covered prefix.

        The covered prefix has already been replaced by a marker in an older
        frame. Retaining its raw bytes (within the maximum match window) lets a
        subsequent overlapping match extend the masked span without duplicating
        the marker. Matches are located before any replacement.
        """
        cutoff = len(value) if final else len(value) - self.partial_suffix_length(value)
        if cutoff == 0:
            return "", value, covered_prefix
        spans = merge(
            ((0, covered_prefix),) if covered_prefix else (),
            *(_pattern_spans(pattern, value) for pattern in self._text_url_patterns),
            *(_pattern_spans(pattern, value) for pattern in self._text_hex_patterns),
            *(_literal_spans(variant, value) for variant in self._text_variants),
        )

        parts: list[str] = []
        cursor = 0
        for start, end in _overlapping_regions(spans):
            if start >= cutoff:
                break
            parts.append(value[cursor:start])
            if start or not covered_prefix:
                parts.append(REDACTION_MARKER)
            cursor = end
            if cursor >= cutoff:
                break
        parts.append(value[cursor:cutoff])
        return "".join(parts), value[cutoff:], max(0, cursor - cutoff)

    def redact_text(self, value: str) -> str:
        redacted = value
        for pattern in self._text_url_patterns:
            redacted = pattern.sub(REDACTION_MARKER, redacted)
        for pattern in self._text_hex_patterns:
            redacted = pattern.sub(REDACTION_MARKER, redacted)
        for variant in self._text_variants:
            redacted = redacted.replace(variant, REDACTION_MARKER)
        return redacted

    def redact_bytes(self, value: bytes) -> bytes:
        redacted = value
        marker = REDACTION_MARKER.encode("utf-8")
        for pattern in self._byte_url_patterns:
            redacted = pattern.sub(marker, redacted)
        for pattern in self._byte_hex_patterns:
            redacted = pattern.sub(marker, redacted)
        for variant in self._byte_variants:
            redacted = redacted.replace(variant, marker)
        return redacted

    def contains_secret(self, value: Any, *, _depth: int = 0) -> bool:
        if _depth > 20:
            return True
        if isinstance(value, str):
            return self.redact_text(value) != value
        if isinstance(value, (bytes, bytearray, memoryview)):
            raw = bytes(value)
            return self.redact_bytes(raw) != raw
        if isinstance(value, Mapping):
            return any(
                self.contains_secret(key, _depth=_depth + 1)
                or self.contains_secret(item, _depth=_depth + 1)
                for key, item in value.items()
            )
        if isinstance(value, Sequence) and not isinstance(value, str):
            return any(
                self.contains_secret(item, _depth=_depth + 1)
                for item in value
            )
        if isinstance(value, BaseException):
            return self.contains_secret(str(value), _depth=_depth + 1)
        return False

    def redact_value(self, value: Any, *, _depth: int = 0) -> Any:
        if _depth > 20:
            return {"type": "depth_limited"}
        if isinstance(value, str):
            return self.redact_text(value)
        if isinstance(value, (bytes, bytearray, memoryview)):
            return self.redact_bytes(bytes(value))
        if isinstance(value, BaseException):
            return self.redact_text(str(value))
        if isinstance(value, Mapping):
            return {
                self.redact_text(str(key)): self.redact_value(
                    item,
                    _depth=_depth + 1,
                )
                for key, item in value.items()
            }
        if isinstance(value, Sequence) and not isinstance(value, str):
            return [
                self.redact_value(item, _depth=_depth + 1)
                for item in value
            ]
        if isinstance(value, float) and not math.isfinite(value):
            return None
        if value is None or isinstance(value, (bool, int, float)):
            return value
        return self.redact_text(str(value))
