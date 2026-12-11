# Notey

Notey is a browser-based collaborative board app with one infinite, pannable
and zoomable workspace. Place and freely arrange lists, text, standalone
tasks, images, embedded boards, and colorful sticky notes on the same canvas.
Resize sticky notes from either corner, and paint anywhere on the workspace.
Each browser device has a nickname that can be changed in Settings. Board
owners can choose a dotted, lined, or plain workspace background in Settings;
dotted is the default. Nickname, background, visibility, and sharing changes
save automatically.

Board owners can invite registered device nicknames as Viewers, Commentators,
or Editors. Boards are private by default; enabling "Anyone with the link"
creates a view-only link. Commentators can add comments, while Editors can
change board content. Images can be pasted or uploaded (PNG, JPEG, GIF, or
WebP, up to 1 MB each).

## Getting started

Python 3.10 or newer is recommended.

```bash
python -m pip install -r requirements.txt
python app.py
```

Open <http://localhost:5000> in a browser and choose a unique nickname for
that device. To invite someone by nickname, they must first open Notey on
their device and register a nickname. Boards and device profiles are stored
as JSON files in the `data/` directory. Set `NOTEY_DATA_DIR` to use a
different storage directory.

## Project layout

- `app.py` - application entry point
- `notey/` - Flask application package and routes
- `templates/` - HTML templates
- `static/` - browser CSS and JavaScript
- `tests/` - application tests

## Tests

```bash
python -m unittest discover -s tests
```

Use the toolbar to place an object at the workspace center, drag its grip to
move it, scroll to zoom, and select Move to pan the canvas (middle-drag also
pans). Enable Laptop mode in Settings to pan with the arrow keys (hold Shift to
move faster). Adjust its smooth pan speed there while Laptop mode is enabled.
Laptop mode and its speed are saved on this device. Export copies board text to
the clipboard; if clipboard access is blocked, the selected export text opens
so it can be copied manually.
Drag a sticky note's bottom-right corner to resize it. Paint mode draws across
the whole workspace; its popover lets you choose Brush or Eraser, brush size,
and colour. Paint marks stay visible when Paint mode is off.
Right-click a workspace item or list card to rename it, change its background
colour, delete it, or use the available task actions to attach an image or add
a comment. Existing comments remain visible on their tasks.
Shift-click workspace items to select several, then drag any selected item's
grip to move the group. Board owners can rename or delete the current board in
Settings; deleting a task from a list asks for confirmation.
Drag a task's grip within its list to change the order.
Use Settings to copy the board and embedded sub-boards as sorted plain text.
Right-click a selected item to apply Rename, Colour, Delete, and supported task
actions to the whole selection. Arrange evens out spacing while preserving rows
and columns.
Existing device notes and lists are migrated into the shared workspace when
the device first registers. The older `/notes/<device-id>` API remains
available for compatibility.

Device credentials are stored in that browser's local storage. Use HTTPS when
exposing the app over an untrusted network; anyone with a board link can view
that board while link access is enabled.
