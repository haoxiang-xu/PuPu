"""Owned per-run Unchain media stores and serialized lifecycle management."""
from __future__ import annotations

import contextlib
import functools
import hashlib
import json
import os
import shutil
import stat
import threading
import time
from pathlib import Path

try:
    import fcntl
except ImportError:  # Windows must fail closed until a cross-process lock exists.
    fcntl = None

_TTL = 3600
_PENDING_BYTES = 512 * 1024 * 1024
_PENDING_RUNS = 64
_SWEEPER_STARTED = False
_SWEEPER_LOCK = threading.Lock()


def _root():
    raw = os.environ.get("UNCHAIN_DATA_DIR", "").strip()
    if not raw:
        raise RuntimeError("missing data directory")
    return Path(raw).expanduser().resolve() / "openbox-offline-history-v1"


def _key(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


@contextlib.contextmanager
def media_lock():
    if fcntl is None:
        raise RuntimeError("media locking unavailable")
    root = _root()
    root.mkdir(parents=True, exist_ok=True)
    fd = os.open(root / "media-lifecycle.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


def _run_directory(chat_id, operation_id):
    return _root() / "media-v1" / _key(chat_id) / _key(operation_id)


def _unit_directory(chat_id, operation_id, kind, item_id):
    if kind not in ("attachment", "skill") or type(item_id) is not str or not item_id:
        raise ValueError("invalid media identity")
    return _run_directory(chat_id, operation_id) / (kind + "-" + _key(item_id))


def _is_deleted(chat_id):
    from unchain.persistence.sqlite_chat_deletion_v2 import is_chat_deleted
    return is_chat_deleted(database_path=_root() / "journal.sqlite3", owner_chat_id=chat_id)


def assert_not_deleted(chat_id):
    if _is_deleted(chat_id):
        raise RuntimeError("chat deleted")


def _validate_owned_directory(path):
    for parent in (path, path.parent, path.parent.parent, path.parent.parent.parent):
        if parent.is_symlink():
            raise RuntimeError("media directory symlink")


def media_repository(chat_id, operation_id, item_id, *, create, kind="attachment"):
    """Called only under media_lock; each artifact owns its entire store."""
    from unchain.persistence.sqlite_v2 import SQLiteContextV2Store
    assert_not_deleted(chat_id)
    path = _unit_directory(chat_id, operation_id, kind, item_id)
    _validate_owned_directory(path)
    if create:
        path.mkdir(parents=True, exist_ok=True)
        marker = path / "owner.json"
        if not marker.exists():
            payload = {"schema": "openbox.media.owner.v1", "chat_id": chat_id, "operation_id": operation_id, "kind": kind, "item_id": item_id,
                       "created_at": time.time()}
            temporary = path / "owner.pending"
            with temporary.open("x", encoding="utf-8") as output:
                os.chmod(temporary, 0o600)
                json.dump(payload, output, separators=(",", ":"))
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, marker)
            directory_fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
    marker = path / "owner.json"
    if marker.is_symlink() or not marker.is_file():
        raise RuntimeError("media owner unavailable")
    owner = json.loads(marker.read_text(encoding="utf-8"))
    if (type(owner) is not dict or set(owner) != {"schema", "chat_id", "operation_id", "kind", "item_id", "created_at"}
            or owner["schema"] != "openbox.media.owner.v1" or owner["chat_id"] != chat_id
            or owner["operation_id"] != operation_id or owner["kind"] != kind or owner["item_id"] != item_id
            or type(owner["created_at"]) not in (int, float)):
        raise RuntimeError("media owner mismatch")
    return SQLiteContextV2Store(database_path=path / "store.sqlite3", object_directory=path / "objects").bind_execution(chat_id)


def _run_committed(chat_id, operation_id, kind, item_id):
    from route_openbox_history import _repository
    snapshot = _repository(chat_id).capture_snapshot()
    prepared = aborted = False
    for event in snapshot.events:
        if event.attempt.attempt_id != operation_id:
            continue
        if kind == "skill" and event.event_type == "host.started" and event.payload.get("skill_bundle"):
            return "committed"
        if kind == "skill" and event.event_type == "openbox.skill.prepared" and event.payload.get("skill_bundle"):
            prepared = True
        if kind == "skill" and event.event_type == "openbox.skill.aborted":
            aborted = True
        if kind != "attachment" or event.event_type != "user.message":
            continue
        if any(item.get("id") == item_id for item in event.payload.get("attachments", [])):
            return "committed"
        for part in event.payload.get("media_parts", []):
            identity = json.dumps([part["attachment_id"], part["page_number"], part["sha256"]], ensure_ascii=False, separators=(",", ":"))
            if item_id == "derived-" + hashlib.sha256(identity.encode()).hexdigest():
                return "committed"
    if kind == "skill" and prepared:
        return "aborted" if aborted else "uncertain"
    return "pending"


def _owned_runs():
    media = _root() / "media-v1"
    if not media.exists():
        return
    if media.is_symlink():
        raise RuntimeError("media directory symlink")
    for chat in media.iterdir():
        if chat.is_symlink() or not chat.is_dir():
            raise RuntimeError("invalid media directory")
        for run in chat.iterdir():
            if run.is_symlink() or not run.is_dir():
                raise RuntimeError("invalid media directory")
            for unit in run.iterdir():
                if unit.is_symlink() or not unit.is_dir():
                    raise RuntimeError("invalid media directory")
                yield from _owned_unit(chat, run, unit)


def _owned_unit(chat, run, unit):
    marker = unit / "owner.json"
    if marker.is_symlink() or not marker.is_file():
        # Before the atomic marker is published no Unchain store can be opened.
        if not (unit / "store.sqlite3").exists() and not (unit / "objects").exists():
            _remove_unit(unit)
            return
        raise RuntimeError("media owner unavailable")
    owner = json.loads(marker.read_text(encoding="utf-8"))
    if (type(owner) is not dict or set(owner) != {"schema", "chat_id", "operation_id", "kind", "item_id", "created_at"}
            or owner["schema"] != "openbox.media.owner.v1" or type(owner["chat_id"]) is not str
            or type(owner["operation_id"]) is not str or type(owner["item_id"]) is not str
            or owner["kind"] not in ("attachment", "skill") or type(owner["created_at"]) not in (int, float)
            or chat.name != _key(owner["chat_id"]) or run.name != _key(owner["operation_id"])
            or unit.name != owner["kind"] + "-" + _key(owner["item_id"])):
        raise RuntimeError("media owner mismatch")
    yield unit, owner


def _directory_bytes(path):
    total = 0
    for root, dirs, files in os.walk(path, followlinks=False):
        for name in dirs + files:
            info = os.lstat(Path(root) / name)
            if stat.S_ISLNK(info.st_mode):
                raise RuntimeError("media object symlink")
            if stat.S_ISREG(info.st_mode):
                total += info.st_size
    return total


def _remove_unit(path):
    _directory_bytes(path)
    shutil.rmtree(path)
    for parent in (path.parent, path.parent.parent):
        try:
            parent.rmdir()
        except OSError:
            break


def prune_pending_locked(*, now=None):
    now = time.time() if now is None else now
    count = total = 0
    for path, owner in list(_owned_runs() or ()):
        if _is_deleted(owner["chat_id"]):
            _remove_unit(path)
            continue
        status = _run_committed(owner["chat_id"], owner["operation_id"], owner["kind"], owner["item_id"])
        if status == "committed":
            continue
        if status == "aborted" or (status == "pending" and now - owner["created_at"] >= _TTL):
            _remove_unit(path)
            continue
        count += 1
        total += _directory_bytes(path)
    return count, total


def delete_openbox_chat(chat_id, operation_id):
    """Tombstone journal execution before deleting only its owned media stores."""
    if os.environ.get("PUPU_OPENBOX_OFFLINE") != "1" or not _root().exists():
        return
    from route_openbox_history import _repository, _valid_id
    from unchain.persistence.sqlite_chat_deletion_v2 import ChatDeletionScope, SQLiteChatDeletionV2Service
    if not _valid_id(chat_id):
        # Such an ID cannot occur in this bounded OpenBox journal.
        return
    if type(operation_id) is not str or not operation_id:
        raise ValueError("invalid deletion identity")
    operation_id = "obdel-" + hashlib.sha256(operation_id.encode("utf-8")).hexdigest()
    with media_lock():
        if not _is_deleted(chat_id):
            _repository(chat_id)
        # The offline journal predates the complete deletion plane. Initialize
        # missing core stores via their public constructors, not ad-hoc SQL.
        from unchain.persistence.sqlite_v2 import SQLiteContextV2Store
        from unchain.persistence.sqlite_context_compiler_v2 import SQLiteContextCompilerV2Store
        from unchain.persistence.sqlite_memory_v2 import SQLiteMemoryV2Store
        from unchain.persistence.sqlite_curator_v2 import SQLiteCuratorV2Store
        from unchain.persistence.sqlite_promotion_v2 import SQLitePromotionV2Store
        from unchain.persistence.sqlite_legacy_bootstrap_v2 import SQLiteLegacyBootstrapService
        from unchain.persistence.sqlite_memory_host_v2 import initialize_sqlite_memory_host_v2_schema
        database, objects = _root() / "journal.sqlite3", _root() / "objects"
        context = SQLiteContextV2Store(database_path=database, object_directory=objects)
        SQLiteContextCompilerV2Store(context_store=context)
        SQLiteMemoryV2Store(database_path=database, object_directory=objects)
        SQLiteCuratorV2Store(database_path=database, object_directory=objects)
        SQLitePromotionV2Store(database_path=database, object_directory=objects)
        SQLiteLegacyBootstrapService(context)
        initialize_sqlite_memory_host_v2_schema(database_path=database)
        receipt = SQLiteChatDeletionV2Service(database_path=_root() / "journal.sqlite3").delete_chat(
            scope=ChatDeletionScope(owner_chat_id=chat_id, execution_ids=(chat_id,)), operation_id=operation_id)
        if receipt.owner_chat_id != chat_id:
            raise RuntimeError("chat deletion receipt mismatch")
        directory = _root() / "media-v1" / _key(chat_id)
        if directory.is_symlink():
            raise RuntimeError("media directory symlink")
        if directory.exists():
            for path, owner in list(_owned_runs() or ()):
                if owner["chat_id"] == chat_id:
                    _directory_bytes(path)
            _directory_bytes(directory)
            shutil.rmtree(directory)


def admit_upload_locked(chat_id, operation_id, item_id, size, *, kind="attachment"):
    count, total = prune_pending_locked()
    exists = _unit_directory(chat_id, operation_id, kind, item_id).is_dir()
    if total + size + 1024 * 1024 > _PENDING_BYTES or (not exists and count >= _PENDING_RUNS):
        raise RuntimeError("pending media quota exceeded")


def serialized_media(func):
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        from route_auth import _is_authorized, _json_error
        if not _is_authorized():
            return _json_error("unauthorized", "Unauthorized", 401)
        try:
            with media_lock():
                prune_pending_locked()
                return func(*args, **kwargs)
        except Exception:
            return _json_error("attachment_unavailable", "Media lifecycle unavailable", 503)
    return wrapper


def start_sweeper():
    global _SWEEPER_STARTED
    if os.environ.get("PUPU_OPENBOX_OFFLINE") != "1":
        return
    with _SWEEPER_LOCK:
        if _SWEEPER_STARTED:
            return
        _SWEEPER_STARTED = True
        def sweep():
            while True:
                try:
                    with media_lock():
                        prune_pending_locked()
                except Exception:
                    pass
                time.sleep(60)
        threading.Thread(target=sweep, name="openbox-media-sweeper", daemon=True).start()
