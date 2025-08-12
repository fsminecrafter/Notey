from flask import Flask, request, jsonify, render_template
import os
import json
import uuid

app = Flask(__name__)
DATA_DIR = "data"
os.makedirs(DATA_DIR, exist_ok=True)

def device_file(device_id):
    return os.path.join(DATA_DIR, f"{device_id}.json")

@app.route("/")
def index():
    return render_template("index.html")

@app.route("/notes/<device_id>", methods=["GET"])
def get_notes(device_id):
    path = device_file(device_id)
    if os.path.exists(path):
        with open(path, "r", encoding="utf-8") as f:
            notes = json.load(f)
    else:
        notes = []
    return jsonify(notes)

@app.route("/notes/<device_id>", methods=["POST"])
def save_notes(device_id):
    notes = request.json
    if not isinstance(notes, list):
        return jsonify({"status": "error", "message": "Invalid data"}), 400
    path = device_file(device_id)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(notes, f, indent=2)
    return jsonify({"status": "success"})

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000)
