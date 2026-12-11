import base64
import hashlib
import hmac
import json
import os
import re
import tempfile
import uuid
from datetime import datetime, timezone

from flask import Blueprint, current_app, jsonify, render_template, request


bp = Blueprint("notey", __name__)
DEVICE_ID_PATTERN = re.compile(r"^[a-fA-F0-9-]{36}$")
TOKEN_PATTERN = re.compile(r"^[a-fA-F0-9]{64}$")
IMAGE_PATTERN = re.compile(r"^data:image/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=]+)$")
ROLES = {"viewer", "commentator", "editor"}
IMAGE_SIGNATURES = {
    "png": b"\x89PNG\r\n\x1a\n",
    "jpeg": b"\xff\xd8\xff",
    "gif": (b"GIF87a", b"GIF89a"),
    "webp": b"RIFF",
}


def _directory(kind):
    path = os.path.join(current_app.config["DATA_DIR"], kind)
    os.makedirs(path, exist_ok=True)
    return path


def _path(kind, item_id):
    return os.path.join(_directory(kind), f"{item_id}.json")


def _read(kind, item_id):
    try:
        with open(_path(kind, item_id), "r", encoding="utf-8") as file:
            return json.load(file)
    except FileNotFoundError:
        return None


def _write(kind, item_id, value):
    path = _path(kind, item_id)
    fd, temporary_path = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".notey-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(value, file, indent=2)
        os.replace(temporary_path, path)
    except OSError:
        if os.path.exists(temporary_path):
            os.unlink(temporary_path)
        raise


def _valid_uuid(value):
    if not isinstance(value, str) or not DEVICE_ID_PATTERN.fullmatch(value):
        return False
    try:
        uuid.UUID(value)
        return True
    except ValueError:
        return False


def _valid_token(value):
    return isinstance(value, str) and TOKEN_PATTERN.fullmatch(value) is not None


def _token_hash(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _profile(device_id):
    if not _valid_uuid(device_id):
        return None
    profile = _read("devices", device_id)
    return profile if isinstance(profile, dict) else None


def _authenticated_device():
    device_id = request.headers.get("X-Device-ID", "")
    token = request.headers.get("X-Device-Token", "")
    profile = _profile(device_id)
    if (
        profile is None
        or not _valid_token(token)
        or not hmac.compare_digest(profile.get("token_hash", ""), _token_hash(token))
    ):
        return None
    return profile


def _board(board_id):
    if not _valid_uuid(board_id):
        return None
    value = _read("boards", board_id)
    if not isinstance(value, dict):
        return None
    value.setdefault("background", "dotted")
    value.setdefault("paint", [])
    if not isinstance(value.get("items"), list):
        value["items"] = _legacy_items(value)
    return value


def _legacy_items(board):
    items = []
    for note in board.get("notes", []):
        if not isinstance(note, dict):
            continue
        items.append({
            "id": str(note.get("id") or uuid.uuid4()),
            "kind": "note",
            "text": str(note.get("text", note.get("content", ""))),
            "x": note.get("x", 24),
            "y": note.get("y", 24),
            "color": note.get("color", "#fffb85"),
            "paint": note.get("paint", []),
        })
    for index, list_item in enumerate(board.get("lists", [])):
        if not isinstance(list_item, dict):
            continue
        items.append({
            **list_item,
            "kind": "list",
            "x": list_item.get("x", 340 + index * 330),
            "y": list_item.get("y", 24),
            "cards": list_item.get("cards", []),
        })
    return items


def _sync_legacy_content(board):
    board["lists"] = [
        item for item in board.get("items", [])
        if item.get("kind") == "list"
    ]
    board["notes"] = [
        {
            "id": item["id"],
            "content": item.get("text", ""),
            "x": item["x"],
            "y": item["y"],
            "color": item.get("color", "#fffb85"),
            "paint": item.get("paint", []),
        }
        for item in board.get("items", [])
        if item.get("kind") == "note"
    ]


def _board_role(board, profile, share_token=None):
    if profile and board.get("owner_id") == profile["id"]:
        return "owner"
    if profile:
        role = board.get("shares", {}).get(profile["id"])
        if role in ROLES:
            return role
    if (
        board.get("visibility") == "link"
        and isinstance(share_token, str)
        and hmac.compare_digest(board.get("share_token", ""), share_token)
    ):
        return "viewer"
    return None


def _accessible_boards(profile):
    result = []
    for filename in os.listdir(_directory("boards")):
        if not filename.endswith(".json"):
            continue
        board = _read("boards", filename[:-5])
        if not isinstance(board, dict):
            continue
        role = _board_role(board, profile)
        if role:
            result.append({
                "id": board["id"],
                "name": board.get("name", "Untitled board"),
                "role": role,
                "owner": board.get("owner_id") == profile["id"],
            })
    return sorted(result, key=lambda item: (not item["owner"], item["name"].casefold()))


def _make_board(owner_id, name, notes=None):
    board_id = str(uuid.uuid4())
    sticky_notes = []
    for note in notes or []:
        if not isinstance(note, dict):
            continue
        sticky_notes.append({
            "id": str(note.get("id") or uuid.uuid4()),
            "text": str(note.get("content", "")),
            "x": min(100000, max(0, note.get("x", 24))) if isinstance(note.get("x", 24), (int, float)) else 24,
            "y": min(100000, max(0, note.get("y", 24))) if isinstance(note.get("y", 24), (int, float)) else 24,
            "color": note.get("color", "#fffb85"),
            "paint": note.get("paint", []),
        })
    first_list = {
        "id": str(uuid.uuid4()),
        "kind": "list",
        "title": "To do",
        "x": 340,
        "y": 24,
        "cards": [],
    }
    items = sticky_notes + [first_list]
    board = {
        "id": board_id,
        "name": name,
        "owner_id": owner_id,
        "visibility": "private",
        "background": "dotted",
        "paint": [],
        "share_token": uuid.uuid4().hex,
        "shares": {},
        "lists": [first_list],
        "notes": [
            {
                "id": note["id"],
                "content": note["text"],
                "x": note["x"],
                "y": note["y"],
                "color": note["color"],
                "paint": note["paint"],
            }
            for note in sticky_notes
        ],
        "items": items,
    }
    _write("boards", board_id, board)
    return board


def _nickname_is_available(nickname, except_id=None):
    normalized = nickname.casefold()
    for filename in os.listdir(_directory("devices")):
        if not filename.endswith(".json") or filename[:-5] == except_id:
            continue
        profile = _read("devices", filename[:-5])
        if isinstance(profile, dict) and profile.get("nickname", "").casefold() == normalized:
            return False
    return True


def _validate_paint(paint):
    if not isinstance(paint, list) or len(paint) > 10000:
        return False
    for dot in paint:
        if (
            not isinstance(dot, dict)
            or not isinstance(dot.get("x"), (int, float))
            or not isinstance(dot.get("y"), (int, float))
            or not isinstance(dot.get("size"), (int, float))
            or not isinstance(dot.get("color"), str)
            or re.fullmatch(r"#[a-fA-F0-9]{6}", dot["color"]) is None
            or not 0 <= dot["x"] <= 10000
            or not 0 <= dot["y"] <= 10000
            or not 1 <= dot["size"] <= 100
        ):
            return False
    return True


def _validate_workspace_paint(strokes):
    if not isinstance(strokes, list) or len(strokes) > 5000:
        return False
    for stroke in strokes:
        if (
            not isinstance(stroke, dict)
            or not isinstance(stroke.get("color"), str)
            or re.fullmatch(r"#[a-fA-F0-9]{6}", stroke["color"]) is None
            or not isinstance(stroke.get("size"), (int, float))
            or not 1 <= stroke["size"] <= 100
            or not isinstance(stroke.get("points"), list)
            or not 1 <= len(stroke["points"]) <= 20000
        ):
            return False
        for point in stroke["points"]:
            if (
                not isinstance(point, dict)
                or not isinstance(point.get("x"), (int, float))
                or not isinstance(point.get("y"), (int, float))
                or not -1000000 <= point["x"] <= 1000000
                or not -1000000 <= point["y"] <= 1000000
            ):
                return False
    return True


def _validate_board_content(lists, notes):
    if not isinstance(lists, list) or len(lists) > 100:
        return False
    if not isinstance(notes, list) or len(notes) > 500:
        return False
    for note in notes:
        if (
            not isinstance(note, dict)
            or not isinstance(note.get("id"), str)
            or len(note["id"]) > 64
            or not isinstance(note.get("text", ""), str)
            or len(note.get("text", "")) > 10000
            or not isinstance(note.get("x"), (int, float))
            or not isinstance(note.get("y"), (int, float))
            or not 0 <= note["x"] <= 100000
            or not 0 <= note["y"] <= 100000
            or not isinstance(note.get("color"), str)
            or re.fullmatch(r"#[a-fA-F0-9]{6}", note["color"]) is None
            or not _validate_paint(note.get("paint", []))
        ):
            return False
    for list_item in lists:
        if not isinstance(list_item, dict) or not isinstance(list_item.get("title"), str):
            return False
        if len(list_item["title"]) > 120:
            return False
        if list_item.get("kind", "list") == "board":
            if not _valid_uuid(list_item.get("board_id")):
                return False
            continue
        cards = list_item.get("cards")
        if not isinstance(cards, list) or len(cards) > 500:
            return False
        for card in cards:
            if not isinstance(card, dict) or not isinstance(card.get("text", ""), str):
                return False
            if len(card.get("text", "")) > 10000:
                return False
            color = card.get("color", "#ffffff")
            if not isinstance(color, str) or re.fullmatch(r"#[a-fA-F0-9]{6}", color) is None:
                return False
            if not _validate_paint(card.get("paint", [])):
                return False
            image = card.get("image")
            if image is not None:
                match = IMAGE_PATTERN.fullmatch(image) if isinstance(image, str) else None
                if not match:
                    return False
                try:
                    decoded = base64.b64decode(match.group(2), validate=True)
                except (ValueError, base64.binascii.Error):
                    return False
                if len(decoded) > 1024 * 1024:
                    return False
                signature = IMAGE_SIGNATURES[match.group(1)]
                if match.group(1) == "webp":
                    if not decoded.startswith(signature) or decoded[8:12] != b"WEBP":
                        return False
                elif isinstance(signature, tuple):
                    if not decoded.startswith(signature):
                        return False
                elif not decoded.startswith(signature):
                    return False
    return True


def _validate_workspace_items(items):
    if not isinstance(items, list) or len(items) > 1000:
        return False
    valid_kinds = {"note", "list", "text", "task", "image", "board"}
    for item in items:
        if (
            not isinstance(item, dict)
            or item.get("kind") not in valid_kinds
            or not isinstance(item.get("id"), str)
            or len(item["id"]) > 64
            or not isinstance(item.get("x"), (int, float))
            or not isinstance(item.get("y"), (int, float))
            or not -1000000 <= item["x"] <= 1000000
            or not -1000000 <= item["y"] <= 1000000
        ):
            return False
        kind = item["kind"]
        if kind == "board":
            if not _valid_uuid(item.get("board_id")) or not isinstance(item.get("title"), str):
                return False
        elif kind == "list":
            list_item = {**item, "title": item.get("title", "")}
            if not isinstance(list_item["title"], str) or not _validate_board_content([list_item], []):
                return False
        elif kind == "image":
            if not isinstance(item.get("image"), str):
                return False
            probe = {"text": "", "image": item["image"]}
            if not _validate_board_content([{"title": "image", "cards": [probe]}], []):
                return False
            width = item.get("width", 320)
            if not isinstance(width, (int, float)) or not 80 <= width <= 1200:
                return False
        elif kind in {"note", "text"}:
            if not isinstance(item.get("text", ""), str) or len(item.get("text", "")) > 10000:
                return False
            if kind == "note":
                if (
                    not isinstance(item.get("color"), str)
                    or re.fullmatch(r"#[a-fA-F0-9]{6}", item["color"]) is None
                    or not _validate_paint(item.get("paint", []))
                ):
                    return False
                for dimension, minimum, maximum in (("width", 170, 800), ("height", 150, 900)):
                    value = item.get(dimension)
                    if value is not None and (
                        not isinstance(value, (int, float)) or not minimum <= value <= maximum
                    ):
                        return False
        elif kind == "task":
            task = {**item, "text": item.get("text", "")}
            if not _validate_board_content([{"title": "tasks", "cards": [task]}], []):
                return False
    return True


@bp.route("/")
def index():
    return render_template("index.html")


@bp.route("/board/<board_id>")
def board_page(board_id):
    return render_template("index.html", board_id=board_id)


@bp.route("/notes/<device_id>", methods=["GET"])
def get_notes(device_id):
    if not _valid_uuid(device_id):
        return jsonify({"status": "error", "message": "Invalid device ID"}), 400
    path = os.path.join(current_app.config["DATA_DIR"], f"{device_id}.json")
    if not os.path.exists(path):
        return jsonify([])
    try:
        with open(path, "r", encoding="utf-8") as file:
            notes = json.load(file)
    except (OSError, json.JSONDecodeError):
        return jsonify({"status": "error", "message": "Stored notes could not be read"}), 500
    if not isinstance(notes, list):
        return jsonify({"status": "error", "message": "Stored notes are invalid"}), 500
    return jsonify(notes)


@bp.route("/notes/<device_id>", methods=["POST"])
def save_notes(device_id):
    if not _valid_uuid(device_id):
        return jsonify({"status": "error", "message": "Invalid device ID"}), 400
    notes = request.get_json(silent=True)
    if not isinstance(notes, list):
        return jsonify({"status": "error", "message": "Invalid data"}), 400
    path = os.path.join(current_app.config["DATA_DIR"], f"{device_id}.json")
    os.makedirs(current_app.config["DATA_DIR"], exist_ok=True)
    fd, temporary_path = tempfile.mkstemp(
        dir=current_app.config["DATA_DIR"], prefix=".notey-", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(notes, file, indent=2)
        os.replace(temporary_path, path)
    except OSError:
        if os.path.exists(temporary_path):
            os.unlink(temporary_path)
        return jsonify({"status": "error", "message": "Notes could not be saved"}), 500
    return jsonify({"status": "success"})


@bp.route("/api/session/<device_id>", methods=["GET"])
def get_session(device_id):
    profile = _authenticated_device()
    if profile is None or profile["id"] != device_id:
        return jsonify({"message": "Device session is invalid"}), 401
    return jsonify({
        "id": profile["id"],
        "nickname": profile["nickname"],
        "boards": _accessible_boards(profile),
    })


@bp.route("/api/session/<device_id>", methods=["POST"])
def create_session(device_id):
    if not _valid_uuid(device_id):
        return jsonify({"message": "Invalid device ID"}), 400
    data = request.get_json(silent=True) or {}
    token = data.get("token")
    nickname = data.get("nickname")
    if not _valid_token(token):
        return jsonify({"message": "Invalid device token"}), 400
    if not isinstance(nickname, str) or not 1 <= len(nickname.strip()) <= 32:
        return jsonify({"message": "Nickname must be between 1 and 32 characters"}), 400
    nickname = nickname.strip()

    profile = _profile(device_id)
    if profile:
        if not hmac.compare_digest(profile.get("token_hash", ""), _token_hash(token)):
            return jsonify({"message": "Device session is invalid"}), 401
        if not _nickname_is_available(nickname, except_id=device_id):
            return jsonify({"message": "That nickname is already in use"}), 409
        profile["nickname"] = nickname
        _write("devices", device_id, profile)
    else:
        if not _nickname_is_available(nickname):
            return jsonify({"message": "That nickname is already in use"}), 409
        profile = {
            "id": device_id,
            "nickname": nickname,
            "token_hash": _token_hash(token),
        }
        _write("devices", device_id, profile)
        legacy_path = os.path.join(current_app.config["DATA_DIR"], f"{device_id}.json")
        legacy_notes = None
        if os.path.exists(legacy_path):
            try:
                with open(legacy_path, "r", encoding="utf-8") as file:
                    legacy_notes = json.load(file)
            except (OSError, json.JSONDecodeError):
                legacy_notes = None
        _make_board(device_id, "My board", legacy_notes if isinstance(legacy_notes, list) else None)

    return jsonify({
        "id": profile["id"],
        "nickname": profile["nickname"],
        "boards": _accessible_boards(profile),
    })


@bp.route("/api/boards", methods=["POST"])
def create_board():
    profile = _authenticated_device()
    if profile is None:
        return jsonify({"message": "Device session is invalid"}), 401
    data = request.get_json(silent=True) or {}
    name = data.get("name", "Untitled board")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        return jsonify({"message": "Board name must be between 1 and 80 characters"}), 400
    board = _make_board(profile["id"], name.strip())
    return jsonify({"id": board["id"], "name": board["name"], "role": "owner"}), 201


@bp.route("/api/boards/<board_id>/name", methods=["PUT"])
def rename_board(board_id):
    board = _board(board_id)
    if board is None:
        return jsonify({"message": "Board not found"}), 404
    profile = _authenticated_device()
    if _board_role(board, profile) != "owner":
        return jsonify({"message": "Only the board owner can rename this board"}), 403
    data = request.get_json(silent=True)
    name = data.get("name") if isinstance(data, dict) else None
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        return jsonify({"message": "Board name must be between 1 and 80 characters"}), 400
    board["name"] = name.strip()
    _write("boards", board_id, board)
    return jsonify({"status": "success", "name": board["name"]})


@bp.route("/api/boards/<board_id>", methods=["DELETE"])
def delete_board(board_id):
    board = _board(board_id)
    if board is None:
        return jsonify({"message": "Board not found"}), 404
    profile = _authenticated_device()
    if _board_role(board, profile) != "owner":
        return jsonify({"message": "Only the board owner can delete this board"}), 403
    os.remove(_path("boards", board_id))
    return jsonify({"status": "success"})


@bp.route("/api/boards/<board_id>", methods=["GET"])
def get_board(board_id):
    board = _board(board_id)
    if board is None:
        return jsonify({"message": "Board not found"}), 404
    profile = _authenticated_device()
    role = _board_role(board, profile, request.args.get("share"))
    if role is None:
        return jsonify({"message": "You do not have access to this board"}), 403
    result = dict(board)
    result["role"] = role
    result["owner_nickname"] = (_profile(board["owner_id"]) or {}).get("nickname", "Unknown")
    if role == "owner":
        result["share_settings"] = [
            {
                "nickname": (_profile(device_id) or {}).get("nickname", "Unknown"),
                "role": shared_role,
            }
            for device_id, shared_role in board.get("shares", {}).items()
        ]
    else:
        result.pop("share_token", None)
        result.pop("shares", None)
    return jsonify(result)


@bp.route("/api/boards/<board_id>", methods=["PUT"])
def update_board(board_id):
    board = _board(board_id)
    if board is None:
        return jsonify({"message": "Board not found"}), 404
    profile = _authenticated_device()
    role = _board_role(board, profile)
    if role not in {"owner", "editor"}:
        return jsonify({"message": "Only editors can change this board"}), 403
    data = request.get_json(silent=True) or {}
    name = data.get("name", board["name"])
    paint = data.get("paint", board.get("paint", []))
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 80:
        return jsonify({"message": "Board name must be between 1 and 80 characters"}), 400
    if not _validate_workspace_paint(paint):
        return jsonify({"message": "Invalid workspace paint"}), 400

    existing_comments = {
        card.get("id"): card.get("comments", [])
        for item in board.get("items", [])
        for card in ([item] if item.get("kind") == "task" else item.get("cards", []))
        if isinstance(card, dict)
    }
    if "items" in data:
        items = data["items"]
        if not _validate_workspace_items(items):
            return jsonify({"message": "Invalid board content"}), 400
        for item in items:
            if item["kind"] == "task":
                item["comments"] = existing_comments.get(item.get("id"), item.get("comments", []))
            for card in item.get("cards", []):
                card["comments"] = existing_comments.get(card.get("id"), card.get("comments", []))
        board["items"] = items
        board["paint"] = paint
        _sync_legacy_content(board)
    else:
        lists = data.get("lists")
        notes = data.get("notes", board.get("notes", []))
        if not _validate_board_content(lists, notes):
            return jsonify({"message": "Invalid board content"}), 400
        for list_item in lists:
            for card in list_item.get("cards", []):
                card["comments"] = existing_comments.get(card.get("id"), [])
        board["lists"] = lists
        board["notes"] = notes
        board["items"] = _legacy_items(board)
        board["paint"] = paint
    board["name"] = name.strip()
    _write("boards", board_id, board)
    return jsonify({"status": "success"})


@bp.route("/api/boards/<board_id>/settings", methods=["PUT"])
def update_board_settings(board_id):
    board = _board(board_id)
    if board is None:
        return jsonify({"message": "Board not found"}), 404
    profile = _authenticated_device()
    if _board_role(board, profile) != "owner":
        return jsonify({"message": "Only the board owner can change sharing settings"}), 403
    data = request.get_json(silent=True) or {}
    visibility = data.get("visibility")
    requested_shares = data.get("shares")
    background = data.get("background", board.get("background", "dotted"))
    if (
        not isinstance(visibility, str)
        or visibility not in {"private", "link"}
        or not isinstance(background, str)
        or background not in {"none", "dotted", "lines"}
        or not isinstance(requested_shares, list)
    ):
        return jsonify({"message": "Invalid sharing settings"}), 400

    shares = {}
    for share in requested_shares:
        if not isinstance(share, dict) or share.get("role") not in ROLES:
            return jsonify({"message": "Each person needs a valid access role"}), 400
        nickname = share.get("nickname")
        if not isinstance(nickname, str) or not nickname.strip():
            return jsonify({"message": "Enter a nickname to share with"}), 400
        target = None
        for filename in os.listdir(_directory("devices")):
            if not filename.endswith(".json"):
                continue
            candidate = _profile(filename[:-5])
            if candidate and candidate.get("nickname", "").casefold() == nickname.strip().casefold():
                target = candidate
                break
        if target is None:
            return jsonify({"message": f"No device uses the nickname “{nickname.strip()}”"}), 404
        if target["id"] == profile["id"]:
            return jsonify({"message": "You already own this board"}), 400
        shares[target["id"]] = share["role"]

    board["visibility"] = visibility
    board["background"] = background
    board["shares"] = shares
    _write("boards", board_id, board)
    return jsonify({
        "status": "success",
        "visibility": visibility,
        "background": background,
        "shares": requested_shares,
    })


@bp.route("/api/boards/<board_id>/comments", methods=["POST"])
def add_comment(board_id):
    board = _board(board_id)
    if board is None:
        return jsonify({"message": "Board not found"}), 404
    profile = _authenticated_device()
    if _board_role(board, profile) not in {"owner", "editor", "commentator"}:
        return jsonify({"message": "Commenting is not allowed for this device"}), 403
    data = request.get_json(silent=True) or {}
    card_id = data.get("card_id")
    text = data.get("text")
    if not isinstance(card_id, str) or not isinstance(text, str) or not text.strip() or len(text.strip()) > 2000:
        return jsonify({"message": "Comment must be between 1 and 2000 characters"}), 400
    for item in board.get("items", []):
        cards = [item] if item.get("kind") == "task" else item.get("cards", [])
        for card in cards:
            if card.get("id") == card_id:
                comment = {
                    "id": str(uuid.uuid4()),
                    "author": profile["nickname"],
                    "text": text.strip(),
                    "created_at": datetime.now(timezone.utc).isoformat(),
                }
                card.setdefault("comments", []).append(comment)
                _sync_legacy_content(board)
                _write("boards", board_id, board)
                return jsonify({"status": "success", "comment": comment})
    return jsonify({"message": "Task not found"}), 404
