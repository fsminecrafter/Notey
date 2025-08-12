# Notey

A web-based sticky notes app that lets you create, move, edit, and color sticky notes on a board — **plus** a paint mode where you can paint on each note with a brush of adjustable size, paint or erase with mouse clicks, and have your work saved persistently.

---

## Features

- Create multiple sticky notes with editable text.
- Drag and drop sticky notes anywhere on the board.
- Change sticky note background color by middle-click cycling through presets.
- **Paint Mode**:
  - Toggle paint mode on/off with a button.
  - Use mouse wheel to adjust brush size (5–50 px).
  - Left click to paint dots on a sticky note.
  - Right click to erase paint dots near cursor.
  - Painted dots are saved and persist across reloads.
- Notes and painted content saved to backend per device UUID.
- Responsive UI with smooth dragging and painting interactions.

---

## Getting Started

### Prerequisites

Pyhton, flask, json, computer, potato


### How to use

1. Download the repository.
2. Install the prerequisites.
3. Run the app.py
4. Open you'r Web browser
5. Copy paste the addres you get in the terminal

Each note object format:
```json
{
  "id": "uuid",
  "content": "text content",
  "x": 100,
  "y": 100,
  "color": "#fffb85",
  "paint": [
    {"x": 50, "y": 60, "color": "#000000", "size": 10}
  ]
}
