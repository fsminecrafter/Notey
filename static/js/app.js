const boardSelect = document.getElementById("board-select");
const boardTitle = document.getElementById("board-title");
const accessBadge = document.getElementById("access-badge");
const statusMessage = document.getElementById("status-message");
const viewport = document.getElementById("workspace-viewport");
const world = document.getElementById("workspace-world");
const paintLayer = document.getElementById("workspace-paint-layer");
const paintInput = document.getElementById("workspace-paint-input");
const colors = ["#fffb85", "#85ffb1", "#85baff", "#ff8585", "#d685ff", "#ffd685"];
const paintColors = ["#222222", "#ffffff", "#e5484d", "#f59e0b", "#22a06b", "#388bfd", "#a855f7"];
const MIN_LAPTOP_PAN_SPEED = 150;
const MAX_LAPTOP_PAN_SPEED = 1800;
const savedLaptopPanSpeed = Number(localStorage.getItem("laptopPanSpeed"));

let deviceId = localStorage.getItem("deviceId");
let deviceToken = localStorage.getItem("deviceToken");
let profile = null;
let currentBoard = null;
let currentShareToken = "";
let saveTimer = null;
let saveQueue = Promise.resolve();
let sharingDraft = [];
let panMode = false;
let laptopMode = localStorage.getItem("laptopMode") === "true";
let laptopPanSpeed = Number.isFinite(savedLaptopPanSpeed) &&
    savedLaptopPanSpeed >= MIN_LAPTOP_PAN_SPEED &&
    savedLaptopPanSpeed <= MAX_LAPTOP_PAN_SPEED
    ? savedLaptopPanSpeed
    : 900;
const laptopPanKeys = new Set();
let laptopPanFrame = null;
let lastLaptopPanTime = null;
let laptopPanBoost = false;
let panX = 0;
let panY = 0;
let zoom = 1;
let paintMode = false;
let paintTool = "brush";
let brushSize = 10;
let brushColor = "#222222";
let placementIndex = 0;
let activeStroke = null;
let contextTarget = null;
let pendingImageTarget = null;
let selectedItemIds = new Set();
let settingsSaveQueue = Promise.resolve();
let settingsSaveRevision = 0;

function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function makeToken() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

if (!deviceId) {
    deviceId = uuid();
    localStorage.setItem("deviceId", deviceId);
}
if (!deviceToken) {
    deviceToken = makeToken();
    localStorage.setItem("deviceToken", deviceToken);
}

async function api(url, options = {}) {
    const headers = new Headers(options.headers || {});
    headers.set("X-Device-ID", deviceId);
    headers.set("X-Device-Token", deviceToken);
    if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(url, { ...options, headers });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(result.message || "The request could not be completed.");
        error.status = response.status;
        throw error;
    }
    return result;
}

function announce(message, isError = false) {
    statusMessage.textContent = message;
    statusMessage.classList.toggle("error", isError);
    if (!isError) {
        window.setTimeout(() => {
            if (statusMessage.textContent === message) statusMessage.textContent = "";
        }, 2500);
    }
}

function setProfile(nextProfile) {
    profile = nextProfile;
    boardSelect.replaceChildren();
    for (const board of profile.boards) {
        const option = document.createElement("option");
        option.value = board.id;
        option.textContent = board.name;
        boardSelect.appendChild(option);
    }
}

function askForNickname() {
    return new Promise(resolve => {
        const form = document.getElementById("nickname-form");
        const input = document.getElementById("nickname-input");
        const error = document.getElementById("nickname-error");
        const submit = async event => {
            event.preventDefault();
            error.textContent = "";
            try {
                const nextProfile = await api(`/api/session/${deviceId}`, {
                    method: "POST",
                    body: JSON.stringify({ token: deviceToken, nickname: input.value })
                });
                form.removeEventListener("submit", submit);
                document.getElementById("nickname-dialog").close();
                setProfile(nextProfile);
                resolve(nextProfile);
            } catch (requestError) {
                error.textContent = requestError.message;
            }
        };
        form.addEventListener("submit", submit);
        document.getElementById("nickname-dialog").showModal();
        input.focus();
    });
}

async function refreshProfile() {
    profile = await api(`/api/session/${deviceId}`);
    setProfile(profile);
}

async function initialize() {
    try {
        try {
            await refreshProfile();
        } catch (error) {
            if (error.status !== 401) throw error;
            await askForNickname();
        }
        const requestedBoard = document.body.dataset.boardId;
        const shareToken = new URLSearchParams(location.search).get("share") || "";
        if (requestedBoard) await loadBoard(requestedBoard, shareToken);
        else if (profile.boards.length) await loadBoard(profile.boards[0].id);
        else announce("Create a board to start arranging your workspace.");
    } catch (error) {
        announce(error.message, true);
        boardTitle.textContent = "Could not load Notey";
    }
}

function canEdit(board = currentBoard) {
    return board && ["owner", "editor"].includes(board.role);
}

function canComment() {
    return currentBoard && ["owner", "editor", "commentator"].includes(currentBoard.role);
}

function updateToolbar() {
    const editable = canEdit();
    for (const id of ["add-note-btn", "add-list-btn", "add-text-btn", "add-task-btn", "embed-board-btn"]) {
        document.getElementById(id).disabled = !editable;
    }
    document.getElementById("image-upload").disabled = !editable;
    document.getElementById("settings-btn").disabled = !profile;
    document.getElementById("new-board-btn").disabled = !profile;
    document.getElementById("export-board-btn").disabled = !currentBoard;
    document.getElementById("paint-mode-btn").disabled = !editable;
    document.getElementById("access-badge").textContent = currentBoard?.role || "";
    document.getElementById("pan-mode-btn").classList.toggle("active", panMode);
    updateLaptopModeControl();
    if (!editable) paintMode = false;
    document.getElementById("paint-mode-btn").classList.toggle("active", paintMode);
    updatePaintControls();
    document.getElementById("workspace-hint").textContent = paintMode
        ? "Paint anywhere · scroll to change brush size"
        : laptopMode
            ? "Shift-click items to select multiples · drag a selected grip to move them · arrow keys to pan"
            : "Add anything, then drag it anywhere · scroll to zoom · Move to pan · Shift-click to select multiples";
}

function updateViewTransform() {
    const transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    world.style.transform = transform;
    paintLayer.style.transform = transform;
    viewport.style.setProperty("--pan-x", `${panX}px`);
    viewport.style.setProperty("--pan-y", `${panY}px`);
    viewport.style.setProperty("--grid-size", `${24 * zoom}px`);
    document.getElementById("zoom-level").textContent = `${Math.round(zoom * 100)}%`;
}

function updatePaintControls() {
    const controls = document.getElementById("paint-controls");
    controls.hidden = !paintMode || !canEdit();
    document.getElementById("paint-size").value = String(brushSize);
    document.getElementById("paint-size-value").value = String(brushSize);
    for (const [tool, id] of [["brush", "paint-brush-btn"], ["eraser", "paint-eraser-btn"]]) {
        const button = document.getElementById(id);
        const selected = paintTool === tool;
        button.classList.toggle("selected", selected);
        button.setAttribute("aria-pressed", String(selected));
    }
    for (const swatch of document.querySelectorAll(".paint-swatch")) {
        const selected = swatch.dataset.color === brushColor;
        swatch.classList.toggle("selected", selected);
        swatch.setAttribute("aria-pressed", String(selected));
    }
}

function initializePaintControls() {
    const palette = document.getElementById("paint-colors");
    for (const color of paintColors) {
        const swatch = document.createElement("button");
        swatch.type = "button";
        swatch.className = "paint-swatch";
        swatch.dataset.color = color;
        swatch.style.backgroundColor = color;
        swatch.title = color;
        swatch.setAttribute("aria-label", `Paint colour ${color}`);
        swatch.addEventListener("click", () => {
            brushColor = color;
            updatePaintControls();
        });
        palette.appendChild(swatch);
    }
    document.getElementById("paint-size").addEventListener("input", event => {
        brushSize = Number(event.target.value);
        updatePaintControls();
    });
    updatePaintControls();
}

function screenToWorld(clientX, clientY) {
    const rect = viewport.getBoundingClientRect();
    return {
        x: (clientX - rect.left - panX) / zoom,
        y: (clientY - rect.top - panY) / zoom
    };
}

function centerPosition() {
    const rect = viewport.getBoundingClientRect();
    const center = screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const offset = (placementIndex++ % 8) * 28;
    return { x: center.x - 110 + offset, y: center.y - 90 + offset };
}

async function loadBoard(boardId, shareToken = "") {
    if (currentBoard && currentBoard.id !== boardId) await flushPendingSave();
    const url = new URL(`/api/boards/${boardId}`, location.origin);
    if (shareToken) url.searchParams.set("share", shareToken);
    const nextBoard = await api(url.pathname + url.search);
    nextBoard.items ||= [];
    nextBoard.background ||= "dotted";
    nextBoard.paint ||= [];
    selectedItemIds.clear();
    currentBoard = nextBoard;
    currentShareToken = shareToken;

    if (!profile.boards.some(item => item.id === nextBoard.id)) {
        profile.boards.push({
            id: nextBoard.id,
            name: nextBoard.name,
            role: nextBoard.role,
            owner: nextBoard.role === "owner"
        });
        setProfile(profile);
    }
    boardSelect.value = nextBoard.id;
    boardTitle.textContent = nextBoard.name;
    viewport.dataset.background = nextBoard.background;
    updateToolbar();
    renderWorkspace();
    updateViewTransform();
    if (location.pathname !== `/board/${nextBoard.id}`) {
        history.pushState({}, "", `/board/${nextBoard.id}${shareToken ? `?share=${encodeURIComponent(shareToken)}` : ""}`);
    }
}

function queueBoardSave(board) {
    const body = JSON.stringify({ name: board.name, items: board.items, paint: board.paint || [] });
    saveQueue = saveQueue
        .then(() => api(`/api/boards/${board.id}`, { method: "PUT", body }))
        .then(() => announce("Saved"))
        .catch(error => announce(error.message, true));
    return saveQueue;
}

function scheduleSave(board = currentBoard) {
    if (!canEdit(board)) return;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
        saveTimer = null;
        queueBoardSave(board);
    }, 350);
}

function flushPendingSave() {
    if (!saveTimer) return saveQueue;
    window.clearTimeout(saveTimer);
    saveTimer = null;
    return currentBoard && canEdit() ? queueBoardSave(currentBoard) : saveQueue;
}

function createItem(kind, properties = {}) {
    if (!canEdit()) return null;
    const position = centerPosition();
    const item = {
        id: uuid(),
        kind,
        x: position.x,
        y: position.y,
        ...properties
    };
    currentBoard.items.push(item);
    renderWorkspace();
    scheduleSave();
    return item;
}

function askForText(title, initialValue = "", label = "Name", maxLength = 120) {
    const dialog = document.getElementById("prompt-dialog");
    const form = document.getElementById("prompt-form");
    const input = document.getElementById("prompt-input");
    return new Promise(resolve => {
        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            dialog.close();
            resolve(value);
        };
        document.getElementById("prompt-title").textContent = title;
        document.getElementById("prompt-label").textContent = label;
        input.value = initialValue;
        input.maxLength = maxLength;
        form.onsubmit = event => {
            event.preventDefault();
            finish(input.value);
        };
        document.getElementById("prompt-cancel-btn").onclick = () => finish(null);
        document.getElementById("prompt-close-btn").onclick = () => finish(null);
        dialog.oncancel = event => {
            event.preventDefault();
            finish(null);
        };
        dialog.onclose = () => {
            if (!settled) {
                settled = true;
                resolve(null);
            }
        };
        dialog.showModal();
        input.focus();
        input.select();
    });
}

function chooseBoardFromDialog(boards) {
    const dialog = document.getElementById("board-picker-dialog");
    const form = document.getElementById("board-picker-form");
    const select = document.getElementById("board-picker-select");
    select.replaceChildren();
    for (const board of boards) {
        const option = document.createElement("option");
        option.value = board.id;
        option.textContent = board.name;
        select.appendChild(option);
    }
    return new Promise(resolve => {
        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            dialog.close();
            resolve(value);
        };
        form.onsubmit = event => {
            event.preventDefault();
            finish(select.value);
        };
        document.getElementById("board-picker-cancel-btn").onclick = () => finish(null);
        document.getElementById("board-picker-close-btn").onclick = () => finish(null);
        dialog.oncancel = event => {
            event.preventDefault();
            finish(null);
        };
        dialog.onclose = () => {
            if (!settled) {
                settled = true;
                resolve(null);
            }
        };
        dialog.showModal();
        select.focus();
    });
}

function addStickyNote() {
    const item = createItem("note", { text: "", color: colors[0], paint: [] });
    if (item) requestAnimationFrame(() => world.querySelector(`[data-item-id="${item.id}"] textarea`)?.focus());
}

async function addList() {
    const name = await askForText("Add a list", "To do", "List name");
    if (!name?.trim()) return;
    createItem("list", { title: name.trim().slice(0, 120), cards: [] });
}

function addText() {
    const item = createItem("text", { text: "" });
    if (item) requestAnimationFrame(() => world.querySelector(`[data-item-id="${item.id}"] textarea`)?.focus());
}

function addTask() {
    const item = createItem("task", { text: "", image: null, color: "#fffb85", comments: [] });
    if (item) requestAnimationFrame(() => world.querySelector(`[data-item-id="${item.id}"] textarea`)?.focus());
}

async function addBoard() {
    const name = await askForText("Create a board", "Untitled board", "Board name");
    if (!name?.trim()) return;
    api("/api/boards", { method: "POST", body: JSON.stringify({ name: name.trim() }) })
        .then(async created => {
            await refreshProfile();
            await loadBoard(created.id);
        })
        .catch(error => announce(error.message, true));
}

async function addEmbeddedBoard() {
    const candidates = profile.boards.filter(item => item.id !== currentBoard.id);
    if (!candidates.length) {
        announce("Create or open another board before embedding one.", true);
        return;
    }
    const selectedId = await chooseBoardFromDialog(candidates);
    const selected = candidates.find(item => item.id === selectedId);
    if (!selected) return;
    createItem("board", { title: selected.name, board_id: selected.id });
}

function createHeader(item, element, label) {
    const header = document.createElement("div");
    header.className = "item-header";
    const grip = document.createElement("span");
    grip.className = "item-grip";
    grip.textContent = "⠿";
    grip.title = "Drag to move";
    header.appendChild(grip);
    const title = document.createElement("span");
    title.className = "item-label";
    title.textContent = item.title || label;
    header.appendChild(title);
    if (canEdit()) {
        if (item.kind === "note") {
            const colorButton = document.createElement("button");
            colorButton.className = "small-button";
            colorButton.type = "button";
            colorButton.textContent = "Color";
            colorButton.addEventListener("click", () => {
                const index = colors.indexOf(item.color || colors[0]);
                item.color = colors[(index + 1) % colors.length];
                element.style.backgroundColor = item.color;
                scheduleSave();
            });
            header.appendChild(colorButton);
        }
        const remove = document.createElement("button");
        remove.className = "item-delete";
        remove.type = "button";
        remove.textContent = "×";
        remove.title = "Remove from workspace";
        remove.addEventListener("click", () => {
            currentBoard.items = currentBoard.items.filter(candidate => candidate.id !== item.id);
            selectedItemIds.delete(item.id);
            element.remove();
            scheduleSave();
        });
        header.appendChild(remove);
        grip.addEventListener("pointerdown", event => beginItemDrag(event, item, element, grip));
    }
    element.appendChild(header);
    return header;
}

function closeItemContextMenu() {
    const menu = document.getElementById("item-context-menu");
    menu.hidden = true;
    document.getElementById("item-context-actions").hidden = false;
    document.getElementById("item-colour-options").hidden = true;
    contextTarget = null;
}

function applyItemColour(color) {
    if (!contextTarget || currentBoard !== contextTarget.board) return;
    const targets = contextTarget.items || [contextTarget.card || contextTarget.item];
    for (const target of targets) target.color = color;
    const board = contextTarget.board;
    closeItemContextMenu();
    renderWorkspace();
    scheduleSave(board);
}

function openItemContextMenu(event) {
    if (!canEdit() && !canComment()) return;
    const cardElement = event.target.closest(".list-task");
    let target;
    if (cardElement) {
        const list = currentBoard.items.find(item =>
            item.id === cardElement.dataset.listId && item.kind === "list"
        );
        const card = list?.cards?.find(item => item.id === cardElement.dataset.taskId);
        if (list && card) target = { board: currentBoard, list, card };
    } else {
        const itemElement = event.target.closest(".world-item");
        const item = currentBoard.items.find(candidate =>
            candidate.id === itemElement?.dataset.itemId
        );
        if (item) target = { board: currentBoard, item };
    }
    if (!target) return;
    if (target.item && selectedItemIds.has(target.item.id)) {
        const items = currentBoard.items.filter(item => selectedItemIds.has(item.id));
        if (items.length > 1) target.items = items;
    }

    const targets = target.items || [target.card || target.item];
    const editable = canEdit();
    const commentable = canComment() && (
        Boolean(target.card) ||
        (target.items ? target.items.every(item => item.kind === "task") : target.item?.kind === "task")
    );
    const attachable = editable && (
        Boolean(target.card) ||
        (target.items ? target.items.every(item => item.kind === "task") : target.item?.kind === "task")
    );
    if (!editable && !commentable) return;

    event.preventDefault();
    contextTarget = target;
    const menu = document.getElementById("item-context-menu");
    menu.querySelector('[data-item-action="rename"]').hidden = !editable;
    menu.querySelector('[data-item-action="colour"]').hidden = !editable;
    menu.querySelector('[data-item-action="attach-image"]').hidden = !attachable;
    menu.querySelector('[data-item-action="remove-image"]').hidden =
        !attachable || !targets.some(item => item.image);
    menu.querySelector('[data-item-action="comment"]').hidden = !commentable;
    menu.querySelector('[data-item-action="delete"]').hidden = !editable;
    menu.querySelector('[data-item-action="arrange"]').hidden = !editable || !target.items;
    menu.hidden = false;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(event.clientX, innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, innerHeight - bounds.height - 8))}px`;
}

function initializeItemContextMenu() {
    const menu = document.getElementById("item-context-menu");
    const palette = document.getElementById("item-colour-palette");
    for (const color of colors) {
        const swatch = document.createElement("button");
        swatch.type = "button";
        swatch.className = "item-colour-swatch";
        swatch.style.backgroundColor = color;
        swatch.title = color;
        swatch.setAttribute("aria-label", `Set background colour to ${color}`);
        swatch.addEventListener("click", () => applyItemColour(color));
        palette.appendChild(swatch);
    }

    menu.addEventListener("click", async event => {
        const action = event.target.closest("[data-item-action]")?.dataset.itemAction;
        if (action === "colour") {
            document.getElementById("item-context-actions").hidden = true;
            document.getElementById("item-colour-options").hidden = false;
            const bounds = menu.getBoundingClientRect();
            const top = Number.parseFloat(menu.style.top) || 0;
            menu.style.top = `${Math.max(8, Math.min(top, innerHeight - bounds.height - 8))}px`;
            return;
        }
        if (!contextTarget || currentBoard !== contextTarget.board) {
            closeItemContextMenu();
            return;
        }
        const target = contextTarget;
        const object = target.card || target.item;
        const targets = target.items || [object];
        if (action === "attach-image") {
            pendingImageTarget = { board: target.board, objects: targets };
            closeItemContextMenu();
            const input = document.getElementById("context-image-upload");
            input.value = "";
            input.click();
            return;
        }
        if (action === "remove-image") {
            for (const item of targets) item.image = null;
            closeItemContextMenu();
            renderWorkspace();
            scheduleSave(target.board);
            return;
        }
        if (action === "comment") {
            closeItemContextMenu();
            const text = await askForText("Add a comment", "", "Comment", 2000);
            if (!text?.trim() || currentBoard !== target.board) return;
            try {
                for (const item of targets) {
                    const result = await api(`/api/boards/${target.board.id}/comments`, {
                        method: "POST",
                        body: JSON.stringify({ card_id: item.id, text })
                    });
                    item.comments ||= [];
                    item.comments.push(result.comment);
                }
                if (currentBoard === target.board) renderWorkspace();
                announce("Comment added");
            } catch (error) {
                if (currentBoard === target.board) renderWorkspace();
                announce(error.message, true);
            }
            return;
        }
        if (action === "rename") {
            closeItemContextMenu();
            const name = await askForText(
                target.items ? "Rename selected items" : "Rename item",
                target.items ? "" : object.title || "",
                "Name"
            );
            if (!name?.trim() || currentBoard !== target.board) return;
            for (const item of target.items || [object]) item.title = name.trim().slice(0, 120);
        } else if (action === "delete") {
            if (target.card) {
                if (!window.confirm("Are you sure you want to delete this task?")) return;
                target.list.cards = target.list.cards.filter(card => card.id !== target.card.id);
            } else {
                const deletedIds = new Set((target.items || [target.item]).map(item => item.id));
                target.board.items = target.board.items.filter(item => !deletedIds.has(item.id));
            }
            closeItemContextMenu();
        } else if (action === "arrange" && target.items) {
            closeItemContextMenu();
            arrangeSelectedItems(target.items, target.board);
            return;
        } else {
            return;
        }
        renderWorkspace();
        scheduleSave(target.board);
    });

    document.getElementById("item-colour-back").addEventListener("click", () => {
        document.getElementById("item-context-actions").hidden = false;
        document.getElementById("item-colour-options").hidden = true;
    });
    document.getElementById("item-custom-colour").addEventListener("change", event => {
        applyItemColour(event.target.value);
    });
    document.getElementById("context-image-upload").addEventListener("change", event => {
        const input = event.target;
        const file = input.files[0];
        const target = pendingImageTarget;
        pendingImageTarget = null;
        input.value = "";
        if (!file || !target || !canEdit(target.board)) return;
        readImageFile(file, image => {
            if (!canEdit(target.board)) return;
            for (const item of target.objects) item.image = image;
            if (currentBoard === target.board) renderWorkspace();
            scheduleSave(target.board);
        });
    });
    world.addEventListener("contextmenu", openItemContextMenu);
    document.addEventListener("pointerdown", event => {
        if (!menu.hidden && !menu.contains(event.target)) closeItemContextMenu();
    });
    window.addEventListener("keydown", event => {
        if (event.key === "Escape" && !menu.hidden) closeItemContextMenu();
    });
}

function findListAtPoint(clientX, clientY) {
    const lists = world.querySelectorAll(".item-list");
    for (const element of Array.from(lists).reverse()) {
        const bounds = element.getBoundingClientRect();
        if (
            clientX >= bounds.left && clientX <= bounds.right &&
            clientY >= bounds.top && clientY <= bounds.bottom
        ) {
            return element;
        }
    }
    return null;
}

function findListCardInsertionPoint(listElement, draggedCardId, centerY) {
    const siblings = Array.from(listElement.querySelectorAll(".list-task"))
        .filter(element => element.dataset.taskId !== draggedCardId);
    for (const [index, element] of siblings.entries()) {
        const bounds = element.getBoundingClientRect();
        if (centerY < bounds.top + bounds.height / 2) {
            return { index, element, markerClass: "reorder-before" };
        }
    }
    const last = siblings.at(-1);
    return {
        index: siblings.length,
        element: last || null,
        markerClass: last ? "reorder-after" : null
    };
}

function arrangeSelectedItems(items, board) {
    if (currentBoard !== board || items.length < 2) return;
    const elementsById = new Map(
        Array.from(world.querySelectorAll(".world-item"), element => [element.dataset.itemId, element])
    );
    const entries = items.map(item => {
        const element = elementsById.get(item.id);
        return element && {
            item,
            x: item.x,
            y: item.y,
            width: Math.max(1, element.offsetWidth),
            height: Math.max(1, element.offsetHeight)
        };
    }).filter(Boolean);
    if (entries.length < 2) return;

    const rows = [];
    for (const entry of [...entries].sort((a, b) => a.y - b.y)) {
        const row = rows.at(-1);
        const tolerance = row
            ? Math.max(12, Math.min(40, Math.min(row.minHeight, entry.height) * 0.2))
            : 0;
        if (!row || entry.y - row.anchor > tolerance) {
            rows.push({ anchor: entry.y, minHeight: entry.height, items: [entry] });
        } else {
            row.minHeight = Math.min(row.minHeight, entry.height);
            row.items.push(entry);
        }
    }

    for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        row.height = row.items.reduce(
            (height, entry) => Math.max(height, entry.y - row.anchor + entry.height),
            0
        );
        if (row.items.length < 2) continue;
        const left = row.items[0].x;
        const right = Math.max(...row.items.map(entry => entry.x + entry.width));
        const itemWidth = row.items.reduce((total, entry) => total + entry.width, 0);
        const gap = Math.max(0, (right - left - itemWidth) / (row.items.length - 1));
        let nextX = left;
        for (const entry of row.items) {
            entry.item.x = nextX;
            nextX += entry.width + gap;
        }
    }

    if (rows.length > 1) {
        const top = rows[0].anchor;
        const bottom = rows.reduce((lowest, row) => Math.max(lowest, row.anchor + row.height), top);
        const totalHeight = rows.reduce((total, row) => total + row.height, 0);
        const gap = Math.max(0, (bottom - top - totalHeight) / (rows.length - 1));
        let nextY = top;
        for (const row of rows) {
            for (const entry of row.items) {
                entry.item.y = nextY + entry.y - row.anchor;
            }
            nextY += row.height + gap;
        }
    }

    renderWorkspace();
    scheduleSave(board);
    announce(`Arranged ${entries.length} items`);
}

function moveWorkspaceItemIntoList(item, list) {
    if (!["note", "text", "image", "task"].includes(item.kind)) return false;
    const card = {
        id: item.id,
        kind: item.kind,
        text: item.kind === "image" ? "" : item.text || "",
        image: item.kind === "image" ? item.image : item.image || null,
        comments: item.comments || []
    };
    if (item.title) card.title = item.title;
    if (item.color) card.color = item.color;
    if (item.paint) card.paint = item.paint;
    if (item.width) card.width = item.width;
    if (item.height) card.height = item.height;
    list.cards ||= [];
    list.cards.push(card);
    currentBoard.items = currentBoard.items.filter(candidate => candidate.id !== item.id);
    renderWorkspace();
    scheduleSave();
    announce(`Added to ${list.title}`);
    return true;
}

function makeWorkspaceItemFromCard(card, position) {
    const kind = ["note", "text", "image", "task"].includes(card.kind) ? card.kind : "task";
    const item = { id: card.id, kind, x: position.x, y: position.y };
    if (card.title) item.title = card.title;
    if (card.color) item.color = card.color;
    if (kind === "image") {
        item.image = card.image;
        item.width = card.width || 320;
        return item;
    }

    item.text = card.text || "";
    if (card.image) item.image = card.image;
    if (card.comments?.length) item.comments = card.comments;
    if (kind === "note" || kind === "task") {
        item.color = card.color || (kind === "note" ? colors[0] : "#fffb85");
        item.paint = card.paint || [];
    }
    if (kind === "note") {
        if (card.width) item.width = card.width;
        if (card.height) item.height = card.height;
    }
    return item;
}

function beginListCardDrag(event, card, parentList, element, grip) {
    if (paintMode || panMode || event.button !== 0 || !canEdit()) return;
    event.preventDefault();
    const bounds = element.getBoundingClientRect();
    const offsetX = event.clientX - bounds.left;
    const offsetY = event.clientY - bounds.top;
    const preview = element.cloneNode(true);
    preview.classList.add("list-task-drag-preview");
    preview.setAttribute("aria-hidden", "true");
    preview.style.width = `${bounds.width}px`;
    preview.style.left = `${bounds.left}px`;
    preview.style.top = `${bounds.top}px`;
    document.body.appendChild(preview);
    let hasMoved = false;
    let targetListElement = null;
    let reorderIndicator = null;
    const board = currentBoard;
    grip.setPointerCapture(event.pointerId);
    element.classList.add("is-picked-up");

    const move = moveEvent => {
        if (!grip.hasPointerCapture(moveEvent.pointerId)) return;
        hasMoved ||= Math.hypot(moveEvent.clientX - event.clientX, moveEvent.clientY - event.clientY) > 4;
        preview.style.left = `${moveEvent.clientX - offsetX}px`;
        preview.style.top = `${moveEvent.clientY - offsetY}px`;
        const nextTarget = hasMoved ? findListAtPoint(moveEvent.clientX, moveEvent.clientY) : null;
        if (targetListElement !== nextTarget) {
            targetListElement?.classList.remove("drop-target");
            targetListElement = nextTarget;
            targetListElement?.classList.add("drop-target");
        }
        if (reorderIndicator) {
            reorderIndicator.element.classList.remove(reorderIndicator.markerClass);
            reorderIndicator = null;
        }
        if (nextTarget === parentListElement && hasMoved) {
            const centerY = moveEvent.clientY - offsetY + bounds.height / 2;
            const insertion = findListCardInsertionPoint(parentListElement, card.id, centerY);
            if (insertion.element) {
                insertion.element.classList.add(insertion.markerClass);
                reorderIndicator = {
                    element: insertion.element,
                    markerClass: insertion.markerClass
                };
            }
        }
    };
    const finish = finishEvent => {
        if (!grip.hasPointerCapture(finishEvent.pointerId)) return;
        grip.releasePointerCapture(finishEvent.pointerId);
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", finish);
        grip.removeEventListener("pointercancel", finish);
        element.classList.remove("is-picked-up");
        targetListElement?.classList.remove("drop-target");
        if (reorderIndicator) {
            reorderIndicator.element.classList.remove(reorderIndicator.markerClass);
        }
        preview.remove();
        if (finishEvent.type !== "pointerup" || !hasMoved || currentBoard !== board) return;

        const dropTarget = findListAtPoint(finishEvent.clientX, finishEvent.clientY);
        if (dropTarget === parentListElement) {
            const centerY = finishEvent.clientY - offsetY + bounds.height / 2;
            const insertion = findListCardInsertionPoint(parentListElement, card.id, centerY);
            const sourceIndex = parentList.cards.findIndex(task => task.id === card.id);
            if (sourceIndex >= 0 && insertion.index !== sourceIndex) {
                parentList.cards.splice(sourceIndex, 1);
                parentList.cards.splice(insertion.index, 0, card);
                renderWorkspace();
                scheduleSave();
                announce("Task reordered");
            }
            return;
        }
        const targetList = dropTarget && board.items.find(item =>
            item.id === dropTarget.dataset.itemId && item.kind === "list"
        );
        if (targetList && targetList !== parentList) {
            parentList.cards = parentList.cards.filter(item => item.id !== card.id);
            targetList.cards ||= [];
            targetList.cards.push(card);
            renderWorkspace();
            scheduleSave();
            announce(`Moved to ${targetList.title}`);
            return;
        }

        const viewportBounds = viewport.getBoundingClientRect();
        const insideViewport =
            finishEvent.clientX >= viewportBounds.left && finishEvent.clientX <= viewportBounds.right &&
            finishEvent.clientY >= viewportBounds.top && finishEvent.clientY <= viewportBounds.bottom;
        if (!insideViewport || dropTarget) return;

        parentList.cards = parentList.cards.filter(item => item.id !== card.id);
        const position = screenToWorld(finishEvent.clientX - offsetX, finishEvent.clientY - offsetY);
        board.items.push(makeWorkspaceItemFromCard(card, position));
        renderWorkspace();
        scheduleSave();
        announce("Moved to workspace");
    };

    const parentListElement = world.querySelector(`.item-list[data-item-id="${parentList.id}"]`);
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
}

function beginItemDrag(event, item, element, grip) {
    if (paintMode || panMode || event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    if (!selectedItemIds.has(item.id)) setSelectedItems([item.id]);
    const elementsById = new Map(
        Array.from(world.querySelectorAll(".world-item"), candidate => [candidate.dataset.itemId, candidate])
    );
    const draggedItems = currentBoard.items
        .filter(candidate => selectedItemIds.has(candidate.id))
        .map(candidate => ({
            item: candidate,
            element: elementsById.get(candidate.id),
            x: candidate.x,
            y: candidate.y
        }))
        .filter(candidate => candidate.element);
    let hasMoved = false;
    let targetListElement = null;
    grip.setPointerCapture(event.pointerId);
    for (const dragged of draggedItems) dragged.element.classList.add("is-moving");
    const move = moveEvent => {
        if (!grip.hasPointerCapture(moveEvent.pointerId)) return;
        hasMoved ||= Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 4;
        const deltaX = (moveEvent.clientX - startX) / zoom;
        const deltaY = (moveEvent.clientY - startY) / zoom;
        for (const dragged of draggedItems) {
            dragged.item.x = dragged.x + deltaX;
            dragged.item.y = dragged.y + deltaY;
            dragged.element.style.left = `${dragged.item.x}px`;
            dragged.element.style.top = `${dragged.item.y}px`;
        }
        const nextTarget = hasMoved && draggedItems.length === 1 &&
            ["note", "text", "image", "task"].includes(item.kind)
            ? findListAtPoint(moveEvent.clientX, moveEvent.clientY)
            : null;
        if (targetListElement !== nextTarget) {
            targetListElement?.classList.remove("drop-target");
            targetListElement = nextTarget;
            targetListElement?.classList.add("drop-target");
        }
    };
    const finish = finishEvent => {
        if (!grip.hasPointerCapture(finishEvent.pointerId)) return;
        grip.releasePointerCapture(finishEvent.pointerId);
        grip.removeEventListener("pointermove", move);
        grip.removeEventListener("pointerup", finish);
        grip.removeEventListener("pointercancel", finish);
        for (const dragged of draggedItems) dragged.element.classList.remove("is-moving");
        targetListElement?.classList.remove("drop-target");
        const dropTarget = finishEvent.type === "pointerup" && hasMoved
            ? findListAtPoint(finishEvent.clientX, finishEvent.clientY)
            : null;
        if (dropTarget && draggedItems.length === 1) {
            const list = currentBoard.items.find(candidate =>
                candidate.id === dropTarget.dataset.itemId && candidate.kind === "list"
            );
            if (list && moveWorkspaceItemIntoList(item, list)) return;
        }
        scheduleSave();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
}

function createPaintOverlay(item, element) {
    const overlay = document.createElement("div");
    overlay.className = "paint-overlay";
    overlay.style.pointerEvents = "none";
    const renderDots = () => {
        overlay.replaceChildren();
        for (const dot of item.paint || []) {
            const paintDot = document.createElement("div");
            paintDot.className = "paint-dot";
            paintDot.style.left = `${dot.x - dot.size / 2}px`;
            paintDot.style.top = `${dot.y - dot.size / 2}px`;
            paintDot.style.width = `${dot.size}px`;
            paintDot.style.height = `${dot.size}px`;
            paintDot.style.backgroundColor = dot.color;
            overlay.appendChild(paintDot);
        }
    };
    renderDots();
    element.appendChild(overlay);
}

function renderWorkspacePaint() {
    paintInput.style.pointerEvents = paintMode && canEdit() ? "auto" : "none";
    paintLayer.style.visibility = "visible";
    paintLayer.replaceChildren();
    for (const stroke of currentBoard?.paint || []) {
        if (!stroke.points?.length) continue;
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        const commands = stroke.points.map((point, index) =>
            `${index ? "L" : "M"} ${point.x} ${point.y}`
        );
        path.setAttribute("d", commands.join(" "));
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", stroke.color);
        path.setAttribute("stroke-width", stroke.size);
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        paintLayer.appendChild(path);
    }
}

function resizeStickyNote(event, item, element, handle) {
    if (paintMode || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startWidth = item.width || 228;
    const startHeight = item.height || 195;
    handle.setPointerCapture(event.pointerId);
    const move = moveEvent => {
        if (!handle.hasPointerCapture(moveEvent.pointerId)) return;
        item.width = Math.min(800, Math.max(170, startWidth + (moveEvent.clientX - startX) / zoom));
        item.height = Math.min(900, Math.max(150, startHeight + (moveEvent.clientY - startY) / zoom));
        element.style.width = `${item.width}px`;
        element.style.height = `${item.height}px`;
    };
    const finish = finishEvent => {
        if (!handle.hasPointerCapture(finishEvent.pointerId)) return;
        handle.releasePointerCapture(finishEvent.pointerId);
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", finish);
        handle.removeEventListener("pointercancel", finish);
        scheduleSave();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
}

function addStickyResizeHandle(item, element) {
    if (!canEdit()) return;
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "note-resize-handle";
    handle.setAttribute("aria-label", "Resize sticky note");
    handle.title = "Drag to resize";
    handle.addEventListener("pointerdown", event => resizeStickyNote(event, item, element, handle));
    element.appendChild(handle);
}

function renderComments(card, container) {
    const comments = document.createElement("div");
    comments.className = "card-comments";
    for (const comment of card.comments || []) {
        const row = document.createElement("div");
        row.className = "comment";
        const author = document.createElement("strong");
        author.textContent = `${comment.author}: `;
        const text = document.createElement("span");
        text.textContent = comment.text;
        row.append(author, text);
        comments.appendChild(row);
    }
    if (comments.childElementCount) container.appendChild(comments);
}

function renderTaskCard(card, parentList) {
    const element = document.createElement("article");
    element.className = "list-task";
    element.dataset.taskId = card.id;
    element.dataset.listId = parentList.id;
    let grip = null;
    if (canEdit()) {
        grip = document.createElement("button");
        grip.className = "list-task-grip";
        grip.type = "button";
        grip.textContent = "⠿";
        grip.title = "Drag to reorder or move to another list or workspace";
        grip.setAttribute("aria-label", "Drag task to reorder or move it");
        element.appendChild(grip);
    }
    if (card.title) {
        const title = document.createElement("div");
        title.className = "list-task-title";
        title.textContent = card.title;
        element.appendChild(title);
    }
    const text = document.createElement("textarea");
    element.style.backgroundColor = card.color || "#fff";
    text.value = card.text || "";
    text.placeholder = "Write a task…";
    text.maxLength = 10000;
    text.disabled = !canEdit();
    text.addEventListener("input", () => {
        card.text = text.value;
        scheduleSave();
    });
    element.appendChild(text);
    if (card.image) {
        const image = document.createElement("img");
        image.className = "task-image";
        image.src = card.image;
        image.alt = "Task attachment";
        element.appendChild(image);
    }
    if (canEdit()) {
        const remove = document.createElement("button");
        remove.className = "small-button delete-task";
        remove.type = "button";
        remove.textContent = "×";
        remove.title = "Delete task";
        remove.setAttribute("aria-label", "Delete task");
        remove.addEventListener("click", () => {
            if (!window.confirm("Are you sure you want to delete this task?")) return;
            parentList.cards = parentList.cards.filter(task => task.id !== card.id);
            renderWorkspace();
            scheduleSave();
        });
        element.appendChild(remove);
    }
    if (card.paint) createPaintOverlay(card, element);
    renderComments(card, element);
    if (grip) {
        grip.addEventListener("pointerdown", event =>
            beginListCardDrag(event, card, parentList, element, grip)
        );
    }
    return element;
}

function makeWorkspaceItem(item) {
    const element = document.createElement("article");
    element.className = `world-item item-${item.kind}`;
    element.dataset.itemId = item.id;
    element.classList.toggle("is-selected", selectedItemIds.has(item.id));
    element.style.left = `${item.x}px`;
    element.style.top = `${item.y}px`;
    if (item.color) element.style.backgroundColor = item.color;

    if (item.kind === "note") {
        item.width ||= 228;
        item.height ||= 195;
        element.style.backgroundColor = item.color || colors[0];
        element.style.width = `${item.width}px`;
        element.style.height = `${item.height}px`;
        createHeader(item, element, "Sticky note");
        const text = document.createElement("textarea");
        text.value = item.text || "";
        text.placeholder = "Write something…";
        text.maxLength = 10000;
        text.disabled = !canEdit();
        text.addEventListener("input", () => {
            item.text = text.value;
            scheduleSave();
        });
        element.appendChild(text);
        createPaintOverlay(item, element);
        addStickyResizeHandle(item, element);
        if (item.comments?.length) renderComments(item, element);
    } else if (item.kind === "text") {
        createHeader(item, element, "Text");
        const text = document.createElement("textarea");
        text.value = item.text || "";
        text.placeholder = "Write anything…";
        text.maxLength = 10000;
        text.disabled = !canEdit();
        text.addEventListener("input", () => {
            item.text = text.value;
            scheduleSave();
        });
        element.appendChild(text);
        if (item.comments?.length) renderComments(item, element);
    } else if (item.kind === "list") {
        createHeader(item, element, item.title || "List");
        const rename = element.querySelector(".item-label");
        if (canEdit()) {
            rename.classList.add("editable-title");
            rename.title = "Double-click to rename";
            rename.addEventListener("dblclick", async () => {
                const name = await askForText("Rename list", item.title, "List name");
                if (name?.trim()) {
                    item.title = name.trim().slice(0, 120);
                    rename.textContent = item.title;
                    scheduleSave();
                }
            });
        }
        for (const task of item.cards || []) element.appendChild(renderTaskCard(task, item));
        if (canEdit()) {
            const add = document.createElement("button");
            add.type = "button";
            add.className = "add-list-task";
            add.textContent = "+ Add task";
            add.addEventListener("click", () => {
                item.cards ||= [];
                item.cards.push({ id: uuid(), text: "", image: null, comments: [] });
                renderWorkspace();
                scheduleSave();
                requestAnimationFrame(() => world.querySelector(`[data-item-id="${item.id}"] .list-task:last-of-type textarea`)?.focus());
            });
            element.appendChild(add);
        }
    } else if (item.kind === "task") {
        element.style.backgroundColor = item.color || "#fffb85";
        createHeader(item, element, "Task");
        const text = document.createElement("textarea");
        text.value = item.text || "";
        text.placeholder = "Write a task…";
        text.maxLength = 10000;
        text.disabled = !canEdit();
        text.addEventListener("input", () => {
            item.text = text.value;
            scheduleSave();
        });
        element.appendChild(text);
        if (item.image) {
            const image = document.createElement("img");
            image.className = "task-image";
            image.src = item.image;
            image.alt = "Task attachment";
            element.appendChild(image);
        }
        renderComments(item, element);
        createPaintOverlay(item, element);
    } else if (item.kind === "image") {
        createHeader(item, element, "Image");
        const image = document.createElement("img");
        image.className = "workspace-image";
        image.src = item.image;
        image.alt = "Workspace image";
        image.style.width = `${item.width || 320}px`;
        element.appendChild(image);
        if (canEdit()) {
            const resize = document.createElement("input");
            resize.type = "range";
            resize.min = "120";
            resize.max = "900";
            resize.value = String(item.width || 320);
            resize.setAttribute("aria-label", "Image width");
            resize.addEventListener("input", () => {
                item.width = Number(resize.value);
                image.style.width = `${item.width}px`;
                scheduleSave();
            });
            element.appendChild(resize);
        }
        if (item.comments?.length) renderComments(item, element);
    } else if (item.kind === "board") {
        createHeader(item, element, item.title || "Embedded board");
        const description = document.createElement("p");
        description.textContent = "Open this board in the workspace.";
        const open = document.createElement("button");
        open.type = "button";
        open.className = "small-button";
        open.textContent = "Open board";
        open.addEventListener("click", () => loadBoard(item.board_id));
        element.append(description, open);
    }

    return element;
}

function renderWorkspace() {
    if (!currentBoard) return;
    const itemIds = new Set(currentBoard.items.map(item => item.id));
    selectedItemIds = new Set([...selectedItemIds].filter(id => itemIds.has(id)));
    world.replaceChildren();
    for (const item of currentBoard.items) world.appendChild(makeWorkspaceItem(item));
    renderWorkspacePaint();
}

function setSelectedItems(itemIds) {
    selectedItemIds = new Set(itemIds);
    for (const element of world.querySelectorAll(".world-item")) {
        element.classList.toggle("is-selected", selectedItemIds.has(element.dataset.itemId));
    }
}

function distanceToSegment(point, start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) return Math.hypot(point.x - start.x, point.y - start.y);
    const projection = Math.max(0, Math.min(1,
        ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared
    ));
    return Math.hypot(point.x - start.x - projection * dx, point.y - start.y - projection * dy);
}

function eraseWorkspacePaint(point, board) {
    const radius = brushSize / zoom;
    const remaining = [];
    for (const stroke of board.paint || []) {
        const points = stroke.points || [];
        if (points.length === 1) {
            if (Math.hypot(points[0].x - point.x, points[0].y - point.y) > radius + stroke.size / 2) {
                remaining.push(stroke);
            }
            continue;
        }

        let fragment = [];
        const saveFragment = () => {
            if (fragment.length) remaining.push({ ...stroke, points: fragment });
            fragment = [];
        };
        for (let index = 1; index < points.length; index += 1) {
            const start = points[index - 1];
            const end = points[index];
            const threshold = radius + stroke.size / 2;
            if (distanceToSegment(point, start, end) > threshold) {
                if (!fragment.length) fragment.push(start);
                fragment.push(end);
                continue;
            }
            const distance = Math.hypot(end.x - start.x, end.y - start.y);
            const steps = Math.max(2, Math.ceil(distance / Math.max(1, radius / 2)));
            for (let step = 0; step <= steps; step += 1) {
                const fraction = step / steps;
                const sample = {
                    x: start.x + (end.x - start.x) * fraction,
                    y: start.y + (end.y - start.y) * fraction
                };
                if (Math.hypot(sample.x - point.x, sample.y - point.y) <= threshold) {
                    saveFragment();
                } else {
                    fragment.push(sample);
                }
            }
        }
        saveFragment();
    }
    board.paint = remaining;
    renderWorkspacePaint();
}

paintInput.addEventListener("pointerdown", event => {
    if (!paintMode || !canEdit() || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    paintInput.setPointerCapture(event.pointerId);
    const point = screenToWorld(event.clientX, event.clientY);
    if (paintTool === "eraser") {
        activeStroke = { pointerId: event.pointerId, board: currentBoard, eraser: true };
        eraseWorkspacePaint(point, currentBoard);
    } else {
        const stroke = {
            color: brushColor,
            size: Math.min(100, brushSize / zoom),
            points: [point]
        };
        currentBoard.paint ||= [];
        currentBoard.paint.push(stroke);
        activeStroke = { pointerId: event.pointerId, board: currentBoard, stroke };
        renderWorkspacePaint();
    }
});
paintInput.addEventListener("wheel", event => {
    if (!paintMode) return;
    event.preventDefault();
    event.stopPropagation();
    brushSize = Math.min(50, Math.max(1, brushSize + (event.deltaY < 0 ? 1 : -1)));
    updatePaintControls();
}, { passive: false });
paintInput.addEventListener("pointermove", event => {
    if (!activeStroke || activeStroke.pointerId !== event.pointerId) return;
    const point = screenToWorld(event.clientX, event.clientY);
    if (activeStroke.eraser) {
        eraseWorkspacePaint(point, activeStroke.board);
        return;
    }
    activeStroke.stroke.points.push(point);
    renderWorkspacePaint();
});
function finishWorkspacePaint(event) {
    if (!activeStroke || activeStroke.pointerId !== event.pointerId) return;
    const board = activeStroke.board;
    activeStroke = null;
    if (paintInput.hasPointerCapture(event.pointerId)) paintInput.releasePointerCapture(event.pointerId);
    scheduleSave(board);
}
paintInput.addEventListener("pointerup", finishWorkspacePaint);
paintInput.addEventListener("pointercancel", finishWorkspacePaint);
paintInput.addEventListener("contextmenu", event => {
    if (paintMode) event.preventDefault();
});

function readImageFile(file, callback) {
    if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)) {
        announce("Choose a PNG, JPEG, GIF, or WebP image.", true);
        return;
    }
    if (file.size > 1024 * 1024) {
        announce("Images must be 1 MB or smaller.", true);
        return;
    }
    const reader = new FileReader();
    reader.addEventListener("load", () => callback(reader.result));
    reader.addEventListener("error", () => announce("The image could not be read.", true));
    reader.readAsDataURL(file);
}

function addWorkspaceImage(file) {
    if (!canEdit()) return;
    const targetBoard = currentBoard;
    const position = centerPosition();
    readImageFile(file, image => {
        if (!canEdit(targetBoard)) return;
        targetBoard.items.push({
            id: uuid(),
            kind: "image",
            image,
            width: 320,
            ...position
        });
        if (currentBoard === targetBoard) renderWorkspace();
        scheduleSave(targetBoard);
    });
}

function zoomAt(clientX, clientY, factor) {
    const rect = viewport.getBoundingClientRect();
    const pointX = clientX - rect.left;
    const pointY = clientY - rect.top;
    const nextZoom = Math.min(2.5, Math.max(0.3, zoom * factor));
    const worldX = (pointX - panX) / zoom;
    const worldY = (pointY - panY) / zoom;
    panX = pointX - worldX * nextZoom;
    panY = pointY - worldY * nextZoom;
    zoom = nextZoom;
    updateViewTransform();
}

function togglePanMode() {
    panMode = !panMode;
    viewport.classList.toggle("pan-mode", panMode);
    const button = document.getElementById("pan-mode-btn");
    button.classList.toggle("active", panMode);
    button.setAttribute("aria-pressed", String(panMode));
}

function setLaptopMode(enabled) {
    if (laptopMode === enabled) return;
    laptopMode = enabled;
    localStorage.setItem("laptopMode", String(laptopMode));
    if (!laptopMode) stopLaptopPan();
    updateToolbar();
}

function updateLaptopModeControl() {
    document.getElementById("laptop-mode-setting").checked = laptopMode;
    updateLaptopSpeedControl();
}

function updateLaptopSpeedControl() {
    const slider = document.getElementById("laptop-pan-speed");
    slider.value = String(laptopPanSpeed);
    slider.disabled = !laptopMode;
    document.getElementById("laptop-pan-speed-value").value = `${laptopPanSpeed} px/s`;
    document.getElementById("laptop-pan-help").textContent = laptopMode
        ? "Hold the arrow keys to pan. Hold Shift for a temporary speed boost."
        : "Turn on Laptop mode with the switch above to adjust pan speed.";
}

function stopLaptopPan() {
    laptopPanKeys.clear();
    laptopPanBoost = false;
    lastLaptopPanTime = null;
    if (laptopPanFrame !== null) {
        cancelAnimationFrame(laptopPanFrame);
        laptopPanFrame = null;
    }
}

function animateLaptopPan(timestamp) {
    laptopPanFrame = null;
    if (!laptopMode || !laptopPanKeys.size) {
        lastLaptopPanTime = null;
        return;
    }

    const elapsed = lastLaptopPanTime === null
        ? 0
        : Math.min(timestamp - lastLaptopPanTime, 50) / 1000;
    lastLaptopPanTime = timestamp;

    let horizontal = Number(laptopPanKeys.has("ArrowLeft")) - Number(laptopPanKeys.has("ArrowRight"));
    let vertical = Number(laptopPanKeys.has("ArrowUp")) - Number(laptopPanKeys.has("ArrowDown"));
    const directionLength = Math.hypot(horizontal, vertical);
    if (directionLength) {
        const distance = laptopPanSpeed * (laptopPanBoost ? 1.5 : 1) * elapsed / directionLength;
        panX += horizontal * distance;
        panY += vertical * distance;
        updateViewTransform();
    }
    laptopPanFrame = requestAnimationFrame(animateLaptopPan);
}

function startLaptopPan() {
    if (laptopPanFrame !== null) return;
    lastLaptopPanTime = null;
    laptopPanFrame = requestAnimationFrame(animateLaptopPan);
}

function isLaptopPanKeyTarget(target) {
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement || target.isContentEditable ||
        (target instanceof Element && target.closest("dialog"));
}

function renderShareList() {
    const list = document.getElementById("share-list");
    list.replaceChildren();
    for (const [index, share] of sharingDraft.entries()) {
        const item = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = `${share.nickname} — `;
        const role = document.createElement("select");
        for (const value of ["viewer", "commentator", "editor"]) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = value[0].toUpperCase() + value.slice(1);
            role.appendChild(option);
        }
        role.value = share.role;
        role.addEventListener("change", () => {
            sharingDraft[index].role = role.value;
            saveSharing();
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "icon-button";
        remove.textContent = "Remove";
        remove.addEventListener("click", () => {
            sharingDraft.splice(index, 1);
            renderShareList();
            saveSharing();
        });
        item.append(label, role, remove);
        list.appendChild(item);
    }
}

function appendExportText(lines, indent, text) {
    if (!text) return;
    for (const line of String(text).split(/\r?\n/)) {
        lines.push(`${indent}  ${line}`);
    }
}

function appendExportComments(lines, indent, comments) {
    for (const comment of comments || []) {
        lines.push(`${indent}  Comment by ${comment.author}: ${comment.text}`);
    }
}

async function exportBoardAsText(rootBoard) {
    const lines = [];
    const includedBoards = new Set([rootBoard.id]);
    const quote = value => JSON.stringify(String(value || ""));
    const position = value => Number.isFinite(value) ? value : 0;

    async function appendBoard(board, depth) {
        const indent = "  ".repeat(depth);
        if (lines.length) lines.push("");
        lines.push(`${indent}Board ${quote(board.name || "Untitled board")}`);
        const items = (board.items || [])
            .map((item, index) => ({ item, index }))
            .sort((a, b) =>
                position(a.item.y) - position(b.item.y) ||
                position(a.item.x) - position(b.item.x) ||
                a.index - b.index
            );

        for (const { item } of items) {
            lines.push("");
            if (item.kind === "list") {
                lines.push(`${indent}List ${quote(item.title || "Untitled list")}`);
                for (const card of item.cards || []) {
                    const text = String(card.text || "").trim();
                    const title = String(card.title || "").trim();
                    const textLines = text.split(/\r?\n/);
                    const label = title || textLines.shift() || (card.image ? "Image task" : "Task");
                    lines.push(`${indent}* ${label}`);
                    appendExportText(lines, indent, title ? text : textLines.join("\n"));
                    if (card.image) lines.push(`${indent}  [Image attached]`);
                    appendExportComments(lines, indent, card.comments);
                }
            } else if (item.kind === "board") {
                const title = item.title || "Embedded board";
                lines.push(`${indent}Embedded board ${quote(title)}`);
                if (includedBoards.has(item.board_id)) {
                    lines.push(`${indent}  [Already included above]`);
                    continue;
                }
                includedBoards.add(item.board_id);
                const nestedBoard = await api(`/api/boards/${item.board_id}`);
                await appendBoard(nestedBoard, depth + 1);
            } else {
                const label = {
                    note: "Post-it",
                    text: "Text",
                    task: "Task",
                    image: "Image"
                }[item.kind] || "Item";
                lines.push(`${indent}${label}${item.title ? ` ${quote(item.title)}` : ""}`);
                appendExportText(lines, indent, item.text);
                if (item.kind === "image" || item.image) {
                    lines.push(`${indent}  [Image attached]`);
                }
                appendExportComments(lines, indent, item.comments);
            }
        }
    }

    await appendBoard(rootBoard, 0);
    return lines.join("\n").trim();
}

async function copyExportToClipboard(text) {
    try {
        if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable.");
        await navigator.clipboard.writeText(text);
    } catch (clipboardError) {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.style.position = "fixed";
        textarea.style.left = "-9999px";
        document.body.appendChild(textarea);
        textarea.select();
        let copied = false;
        try {
            copied = typeof document.execCommand === "function" && document.execCommand("copy");
        } finally {
            textarea.remove();
        }
        if (!copied) throw clipboardError;
    }
}

function showExportText(text) {
    const dialog = document.getElementById("export-text-dialog");
    const textarea = document.getElementById("export-text-content");
    textarea.value = text;
    dialog.showModal();
    textarea.focus();
    textarea.select();
}

async function exportCurrentBoard() {
    const board = currentBoard;
    if (!board) return;
    const button = document.getElementById("export-board-btn");
    button.disabled = true;
    try {
        const text = await exportBoardAsText(board);
        try {
            await copyExportToClipboard(text);
            announce("Board and sub-boards copied as text");
        } catch {
            showExportText(text);
            announce("Clipboard access was blocked. The export is selected for copying.");
        }
    } catch (error) {
        announce(error.message, true);
    } finally {
        button.disabled = !currentBoard;
    }
}

function openSettings() {
    document.getElementById("settings-nickname").value = profile.nickname;
    updateLaptopSpeedControl();
    const boardManagement = document.getElementById("board-management");
    boardManagement.hidden = currentBoard?.role !== "owner";
    if (currentBoard) document.getElementById("settings-board-name").value = currentBoard.name;
    const sharing = document.getElementById("sharing-settings");
    const owner = currentBoard?.role === "owner";
    sharing.hidden = !owner;
    if (owner) {
        document.getElementById("workspace-background").value = currentBoard.background || "dotted";
        document.getElementById("visibility-select").value = currentBoard.visibility;
        sharingDraft = (currentBoard.share_settings || []).map(item => ({ ...item }));
        renderShareList();
        const link = new URL(`/board/${currentBoard.id}`, location.origin);
        link.searchParams.set("share", currentBoard.share_token);
        document.getElementById("share-link").value = link.toString();
        document.getElementById("link-sharing").hidden = currentBoard.visibility !== "link";
    }
    document.getElementById("settings-error").textContent = "";
    document.getElementById("settings-save-status").textContent = "Board settings save automatically.";
    document.getElementById("settings-dialog").showModal();
}

async function saveNickname() {
    const error = document.getElementById("settings-error");
    error.textContent = "";
    try {
        const nextProfile = await api(`/api/session/${deviceId}`, {
            method: "POST",
            body: JSON.stringify({
                token: deviceToken,
                nickname: document.getElementById("settings-nickname").value
            })
        });
        const boards = [...nextProfile.boards];
        if (currentBoard && !boards.some(item => item.id === currentBoard.id)) {
            boards.push({
                id: currentBoard.id,
                name: currentBoard.name,
                role: currentBoard.role,
                owner: currentBoard.role === "owner"
            });
        }
        setProfile({ ...nextProfile, boards });
        if (currentBoard) boardSelect.value = currentBoard.id;
        announce("Nickname updated");
    } catch (requestError) {
        error.textContent = requestError.message;
    }
}

async function renameCurrentBoard() {
    if (currentBoard?.role !== "owner") return;
    const board = currentBoard;
    const name = document.getElementById("settings-board-name").value.trim();
    const error = document.getElementById("settings-error");
    error.textContent = "";
    if (!name || name.length > 80) {
        error.textContent = "Board name must be between 1 and 80 characters.";
        return;
    }
    if (name === board.name) return;

    try {
        await flushPendingSave();
        const result = await api(`/api/boards/${board.id}/name`, {
            method: "PUT",
            body: JSON.stringify({ name })
        });
        if (currentBoard !== board) return;
        board.name = result.name;
        boardTitle.textContent = result.name;
        const profileBoard = profile.boards.find(candidate => candidate.id === board.id);
        if (profileBoard) profileBoard.name = result.name;
        const option = Array.from(boardSelect.options).find(candidate => candidate.value === board.id);
        if (option) option.textContent = result.name;
        document.getElementById("settings-board-name").value = result.name;
        announce("Board renamed");
    } catch (requestError) {
        error.textContent = requestError.message;
    }
}

async function deleteCurrentBoard() {
    if (currentBoard?.role !== "owner") return;
    const board = currentBoard;
    if (!window.confirm(`Are you sure you want to delete “${board.name}”? This cannot be undone.`)) return;
    const error = document.getElementById("settings-error");
    error.textContent = "";

    try {
        await flushPendingSave();
        await api(`/api/boards/${board.id}`, { method: "DELETE" });
        document.getElementById("settings-dialog").close();
        await refreshProfile();
        if (profile.boards.length) {
            await loadBoard(profile.boards[0].id);
        } else {
            currentBoard = null;
            currentShareToken = "";
            selectedItemIds.clear();
            boardTitle.textContent = "No board selected";
            accessBadge.textContent = "";
            viewport.dataset.background = "dotted";
            world.replaceChildren();
            paintLayer.replaceChildren();
            renderWorkspacePaint();
            history.pushState({}, "", "/");
            updateToolbar();
        }
        announce("Board deleted");
    } catch (requestError) {
        error.textContent = requestError.message;
    }
}

function saveSharing() {
    if (!currentBoard || currentBoard.role !== "owner") return;
    const board = currentBoard;
    const settings = {
        visibility: document.getElementById("visibility-select").value,
        background: document.getElementById("workspace-background").value,
        shares: sharingDraft.map(share => ({ ...share }))
    };
    const revision = ++settingsSaveRevision;
    const error = document.getElementById("settings-error");
    error.textContent = "";

    document.getElementById("settings-save-status").textContent = "Saving settings…";
    const request = settingsSaveQueue.catch(() => {}).then(() =>
        api(`/api/boards/${board.id}/settings`, {
            method: "PUT",
            body: JSON.stringify(settings)
        })
    );
    settingsSaveQueue = request.catch(() => {});
    request.then(result => {
        board.visibility = result.visibility;
        board.background = result.background;
        board.share_settings = result.shares;
        if (currentBoard === board && revision === settingsSaveRevision) {
            viewport.dataset.background = result.background;
            document.getElementById("link-sharing").hidden = result.visibility !== "link";
            document.getElementById("workspace-background").value = result.background;
            document.getElementById("visibility-select").value = result.visibility;
            sharingDraft = result.shares.map(share => ({ ...share }));
            renderShareList();
            document.getElementById("settings-save-status").textContent = "Settings saved.";
        }
    }).catch(requestError => {
        if (currentBoard !== board || revision !== settingsSaveRevision) return;
        error.textContent = requestError.message;
        document.getElementById("settings-save-status").textContent = "Settings were not saved.";
    });
}

document.getElementById("new-board-btn").addEventListener("click", addBoard);
document.getElementById("add-note-btn").addEventListener("click", addStickyNote);
document.getElementById("add-list-btn").addEventListener("click", addList);
document.getElementById("add-text-btn").addEventListener("click", addText);
document.getElementById("add-task-btn").addEventListener("click", addTask);
document.getElementById("embed-board-btn").addEventListener("click", addEmbeddedBoard);
document.getElementById("image-upload").addEventListener("change", event => {
    const file = event.target.files[0];
    if (file) addWorkspaceImage(file);
    event.target.value = "";
});
document.getElementById("settings-btn").addEventListener("click", openSettings);
document.getElementById("export-board-btn").addEventListener("click", exportCurrentBoard);
document.getElementById("export-text-close-btn").addEventListener("click", () => {
    document.getElementById("export-text-dialog").close();
});
document.getElementById("export-text-copy-btn").addEventListener("click", async () => {
    const textarea = document.getElementById("export-text-content");
    try {
        await copyExportToClipboard(textarea.value);
        document.getElementById("export-text-dialog").close();
        announce("Board and sub-boards copied as text");
    } catch {
        textarea.focus();
        textarea.select();
        announce("Clipboard access was blocked. Copy the selected text with Ctrl+C or Command+C.", true);
    }
});
document.getElementById("rename-current-board-btn").addEventListener("click", renameCurrentBoard);
document.getElementById("delete-current-board-btn").addEventListener("click", deleteCurrentBoard);
document.getElementById("settings-form").addEventListener("submit", event => {
    event.preventDefault();
    if (document.getElementById("settings-nickname").value !== profile.nickname) saveNickname();
});
document.getElementById("paint-mode-btn").addEventListener("click", () => {
    paintMode = !paintMode;
    if (paintMode && panMode) togglePanMode();
    document.getElementById("paint-mode-btn").classList.toggle("active", paintMode);
    updatePaintControls();
    document.getElementById("workspace-hint").textContent = paintMode
        ? "Paint anywhere · scroll to change brush size"
        : "Add anything, then drag it anywhere · scroll to zoom · Move to pan";
    renderWorkspace();
});
document.getElementById("paint-brush-btn").addEventListener("click", () => {
    paintTool = "brush";
    updatePaintControls();
});
document.getElementById("paint-eraser-btn").addEventListener("click", () => {
    paintTool = "eraser";
    updatePaintControls();
});
document.getElementById("pan-mode-btn").addEventListener("click", togglePanMode);
document.getElementById("zoom-in-btn").addEventListener("click", () => {
    const rect = viewport.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.2);
});
document.getElementById("zoom-out-btn").addEventListener("click", () => {
    const rect = viewport.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1 / 1.2);
});
document.getElementById("zoom-reset-btn").addEventListener("click", () => {
    zoom = 1;
    const rect = viewport.getBoundingClientRect();
    panX = rect.width / 2;
    panY = rect.height / 2;
    updateViewTransform();
});
document.querySelector(".close-dialog").addEventListener("click", () => {
    document.getElementById("settings-dialog").close();
});
document.getElementById("settings-nickname").addEventListener("change", saveNickname);
document.getElementById("laptop-pan-speed").addEventListener("input", event => {
    laptopPanSpeed = Number(event.target.value);
    localStorage.setItem("laptopPanSpeed", String(laptopPanSpeed));
    updateLaptopSpeedControl();
});
document.getElementById("laptop-mode-setting").addEventListener("change", event => {
    setLaptopMode(event.target.checked);
});
document.getElementById("add-share-btn").addEventListener("click", () => {
    const input = document.getElementById("share-nickname");
    const nickname = input.value.trim();
    if (!nickname) return;
    const existing = sharingDraft.find(item => item.nickname.toLowerCase() === nickname.toLowerCase());
    if (existing) existing.role = document.getElementById("share-role").value;
    else sharingDraft.push({ nickname, role: document.getElementById("share-role").value });
    input.value = "";
    renderShareList();
    saveSharing();
});
document.getElementById("visibility-select").addEventListener("change", event => {
    document.getElementById("link-sharing").hidden = event.target.value !== "link";
    saveSharing();
});
document.getElementById("workspace-background").addEventListener("change", event => {
    viewport.dataset.background = event.target.value;
    saveSharing();
});
document.getElementById("copy-link-btn").addEventListener("click", async () => {
    try {
        await navigator.clipboard.writeText(document.getElementById("share-link").value);
        announce("Link copied");
    } catch {
        announce("Copy the link from the field above.", true);
    }
});
boardSelect.addEventListener("change", () => {
    loadBoard(boardSelect.value).catch(error => announce(error.message, true));
});
viewport.addEventListener("click", event => {
    const itemElement = event.target.closest?.(".world-item");
    if (!itemElement) {
        setSelectedItems([]);
        return;
    }
    if (event.target.closest(".list-task, .item-grip, button, input, textarea, select, a")) return;
    const itemId = itemElement.dataset.itemId;
    if (event.shiftKey) {
        const nextSelection = new Set(selectedItemIds);
        if (nextSelection.has(itemId)) nextSelection.delete(itemId);
        else nextSelection.add(itemId);
        setSelectedItems(nextSelection);
        event.preventDefault();
    } else {
        setSelectedItems([itemId]);
    }
});
viewport.addEventListener("pointerdown", event => {
    if (paintMode) return;
    if (!(panMode || event.button === 1) || (panMode && event.target.closest(".world-item"))) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const originalX = panX;
    const originalY = panY;
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add("is-panning");
    const move = moveEvent => {
        panX = originalX + moveEvent.clientX - startX;
        panY = originalY + moveEvent.clientY - startY;
        updateViewTransform();
    };
    const finish = finishEvent => {
        if (!viewport.hasPointerCapture(finishEvent.pointerId)) return;
        viewport.releasePointerCapture(finishEvent.pointerId);
        viewport.removeEventListener("pointermove", move);
        viewport.removeEventListener("pointerup", finish);
        viewport.removeEventListener("pointercancel", finish);
        viewport.classList.remove("is-panning");
    };
    viewport.addEventListener("pointermove", move);
    viewport.addEventListener("pointerup", finish);
    viewport.addEventListener("pointercancel", finish);
});
viewport.addEventListener("wheel", event => {
    if (event.target.closest("textarea, input")) return;
    event.preventDefault();
    zoomAt(event.clientX, event.clientY, event.deltaY < 0 ? 1.08 : 1 / 1.08);
}, { passive: false });
window.addEventListener("paste", event => {
    const imageItem = Array.from(event.clipboardData?.items || [])
        .find(item => item.type.startsWith("image/"));
    if (!imageItem || !canEdit()) return;
    const file = imageItem.getAsFile();
    if (!file) return;
    event.preventDefault();
    const listTask = event.target.closest?.(".list-task");
    const topLevelTask = event.target.closest?.(".item-task[data-item-id]");
    const task = listTask
        ? currentBoard.items.find(item => item.id === listTask.dataset.listId)
            ?.cards?.find(card => card.id === listTask.dataset.taskId)
        : currentBoard.items.find(item => item.id === topLevelTask?.dataset.itemId && item.kind === "task");
    if (task) {
            readImageFile(file, image => {
                task.image = image;
                renderWorkspace();
                scheduleSave();
            });
        return;
    }
    addWorkspaceImage(file);
});
window.addEventListener("popstate", () => {
    const boardId = location.pathname.split("/").pop();
    if (boardId) {
        loadBoard(boardId, new URLSearchParams(location.search).get("share") || "")
            .catch(error => announce(error.message, true));
    }
});

document.getElementById("pan-mode-btn").disabled = false;
document.getElementById("zoom-in-btn").disabled = false;
document.getElementById("zoom-out-btn").disabled = false;
document.getElementById("zoom-reset-btn").disabled = false;
document.querySelector(".link-sharing").hidden = true;
initializePaintControls();
initializeItemContextMenu();
window.addEventListener("resize", () => {
    if (zoom === 1) {
        panX = viewport.clientWidth / 2;
        panY = viewport.clientHeight / 2;
        updateViewTransform();
    }
});
window.addEventListener("keydown", event => {
    const target = event.target;
    if (laptopMode && event.key === "Shift") {
        laptopPanBoost = true;
    }
    if (laptopMode && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key) &&
        !isLaptopPanKeyTarget(target)) {
        event.preventDefault();
        laptopPanKeys.add(event.key);
        startLaptopPan();
        return;
    }
    if (event.code !== "Space" || target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
    event.preventDefault();
    if (!event.repeat && !panMode) togglePanMode();
});
window.addEventListener("keyup", event => {
    if (event.key === "Shift") laptopPanBoost = false;
    if (laptopPanKeys.delete(event.key) && !laptopPanKeys.size) lastLaptopPanTime = null;
    if (event.code === "Space" && panMode) togglePanMode();
});
window.addEventListener("blur", stopLaptopPan);
initialize().then(() => {
    if (!panX && !panY) {
        panX = viewport.clientWidth / 2;
        panY = viewport.clientHeight / 2;
        updateViewTransform();
    }
});
