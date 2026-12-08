"""Yjs document codec shared by the collaboration server and REST projections.

The canonical collaborative value is a ``Y.Map`` named ``content``. Nested JSON
objects/arrays are represented by ``Y.Map``/``Y.Array`` so concurrent edits do
not overwrite an entire nested object. ``Note.content`` is only a JSON
projection of this value.
"""
from __future__ import annotations

from typing import Any

from pycrdt import Array, Doc, Map

CONTENT_KEY = "content"


def _to_shared(value: Any) -> Any:
    if isinstance(value, dict):
        return Map()
    if isinstance(value, list):
        return Array()
    # Yrs numbers are IEEE-754 doubles. Recover JSON integer projections when
    # the value is exactly integral; booleans must remain booleans.
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def _populate_shared(target: Any, value: Any) -> None:
    if isinstance(value, dict) and isinstance(target, Map):
        for key, child in value.items():
            _assign_map_value(target, str(key), child)
    elif isinstance(value, list) and isinstance(target, Array):
        for index, child in enumerate(value):
            target.insert(index, _to_shared(child))
            if isinstance(child, (dict, list)):
                _populate_shared(target[index], child)


def _assign_map_value(target: Map, key: str, value: Any) -> None:
    target[key] = _to_shared(value)
    if isinstance(value, (dict, list)):
        _populate_shared(target.get(key), value)


def _from_shared(value: Any) -> Any:
    if isinstance(value, Map):
        return {str(key): _from_shared(child) for key, child in value.items()}
    if isinstance(value, Array):
        return [_from_shared(child) for child in value]
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def content_map(doc: Doc) -> Map:
    """Return (and if necessary create) the canonical content map."""
    cached = getattr(doc, "_aidrive_content_map", None)
    if isinstance(cached, Map):
        return cached
    if CONTENT_KEY not in doc.keys():
        with doc.transaction():
            doc[CONTENT_KEY] = Map()
    value = doc[CONTENT_KEY]
    if not isinstance(value, Map):
        with doc.transaction():
            doc[CONTENT_KEY] = Map()
        value = doc[CONTENT_KEY]
    # pycrdt returns a fresh Python proxy on every root lookup. Keep one proxy
    # so revision transactions do not even replace the map wrapper.
    doc._aidrive_content_map = value
    return value


def derived_content(doc: Doc) -> dict[str, Any]:
    """Project a Yjs document to the existing ``Note.content`` JSON shape."""
    return _from_shared(content_map(doc))


def _replace_value(target: Any, value: Any) -> Any:
    if isinstance(value, dict) and isinstance(target, Map):
        for key in list(target.keys()):
            if key not in value:
                del target[key]
        for key, child in value.items():
            key = str(key)
            current = target.get(key)
            if key not in target:
                target[key] = _to_shared(child)
                if isinstance(child, (dict, list)):
                    _populate_replacement(target[key], child)
                continue
            if not isinstance(child, (dict, list)) and current == child:
                continue
            replacement = _replace_value(current, child)
            if replacement is not current:
                target[key] = replacement
                if isinstance(child, (dict, list)):
                    _populate_replacement(target.get(key), child)
        return target
    if isinstance(value, list) and isinstance(target, Array):
        common = min(len(target), len(value))
        for index in range(common):
            current = target[index]
            if not isinstance(value[index], (dict, list)) and current == value[index]:
                continue
            replacement = _replace_value(current, value[index])
            if replacement is not current:
                del target[index:index + 1]
                target.insert(index, replacement)
                if isinstance(value[index], (dict, list)):
                    _populate_replacement(target[index], value[index])
        if len(target) > common:
            del target[common:]
        if len(value) > common:
            for offset, child in enumerate(value[common:]):
                target.insert(common + offset, _to_shared(child))
                if isinstance(child, (dict, list)):
                    _populate_replacement(target[common + offset], child)
        return target
    return _to_shared(value)


def _populate_replacement(target: Any, value: Any) -> None:
    """Populate a newly integrated shared value without duplicating old items."""
    if isinstance(target, Map) and isinstance(value, dict):
        for key, child in value.items():
            _assign_map_value(target, str(key), child)
    elif isinstance(target, Array) and isinstance(value, list):
        if len(target):
            del target[:]
        for index, child in enumerate(value):
            target.insert(index, _to_shared(child))
            if isinstance(child, (dict, list)):
                _populate_replacement(target[index], child)


def apply_content_transaction(doc: Doc, content: dict[str, Any] | None) -> bytes:
    """Apply JSON as a normal Yjs transaction, preserving the document identity.

    Returns only the transaction's binary update, suitable for applying to an
    already-loaded copy. An unchanged projection produces an empty update.
    """
    updates: list[bytes] = []

    def observe(event) -> None:
        updates.append(bytes(event.update))

    subscription = doc.observe(observe)
    try:
        with doc.transaction():
            target = content_map(doc)
            _replace_value(target, content if isinstance(content, dict) else {})
    finally:
        doc.unobserve(subscription)
    return updates[-1] if updates else b""


def new_document(content: dict[str, Any] | None = None) -> Doc:
    doc = Doc()
    apply_content_transaction(doc, content)
    return doc


def load_document(binary: bytes | None, content: dict[str, Any] | None = None) -> Doc:
    doc = Doc()
    if binary:
        doc.apply_update(bytes(binary))
    else:
        apply_content_transaction(doc, content)
    return doc


def document_binary(doc: Doc) -> bytes:
    """Serialize the complete current Yjs state (including CRDT history)."""
    return bytes(doc.get_update())
