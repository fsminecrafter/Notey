import base64
import copy
import json
import os
import tempfile
import unittest
import uuid

from notey import create_app


class NoteyTestCase(unittest.TestCase):
    def setUp(self):
        self.data_dir = tempfile.TemporaryDirectory()
        self.app = create_app({
            "TESTING": True,
            "DATA_DIR": self.data_dir.name,
        })
        self.client = self.app.test_client()
        self.device_id = str(uuid.uuid4())

    def tearDown(self):
        self.data_dir.cleanup()

    def register_device(self, nickname):
        device_id = str(uuid.uuid4())
        token = uuid.uuid4().hex + uuid.uuid4().hex
        response = self.client.post(
            f"/api/session/{device_id}",
            json={"token": token, "nickname": nickname},
        )
        self.assertEqual(response.status_code, 200, response.get_json())
        return {
            "id": device_id,
            "token": token,
            "board_id": response.get_json()["boards"][0]["id"],
            "headers": {"X-Device-ID": device_id, "X-Device-Token": token},
        }

    def update_shares(self, owner, board_id, shares, visibility="private", background=None):
        settings = {"visibility": visibility, "shares": shares}
        if background is not None:
            settings["background"] = background
        return self.client.put(
            f"/api/boards/{board_id}/settings",
            json=settings,
            headers=owner["headers"],
        )

    def test_index(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Notey", response.data)
        self.assertIn(b'id="workspace-viewport"', response.data)
        self.assertIn(b'id="add-text-btn"', response.data)
        self.assertIn(b'id="prompt-dialog"', response.data)
        self.assertIn(b'id="workspace-paint-input"', response.data)
        self.assertIn(b'id="paint-eraser-btn"', response.data)
        self.assertIn(b'id="settings-board-name"', response.data)
        self.assertIn(b'id="delete-current-board-btn"', response.data)
        self.assertIn(b'id="export-board-btn"', response.data)
        self.assertIn(b'id="export-text-dialog"', response.data)
        self.assertIn(b'id="export-text-copy-btn"', response.data)
        self.assertIn(b'id="laptop-mode-setting"', response.data)
        self.assertNotIn(b'id="laptop-mode-btn"', response.data)
        self.assertIn(b'data-item-action="arrange"', response.data)
        scripts = self.client.get("/static/js/app.js")
        self.assertEqual(scripts.status_code, 200)
        self.assertNotIn(b"window.prompt", scripts.get_data())
        self.assertNotIn(b"document.execCommand", scripts.get_data())
        scripts.close()

    def test_device_registration_requires_unique_nickname_and_token(self):
        owner = self.register_device("First device")
        duplicate_id = str(uuid.uuid4())
        duplicate = self.client.post(
            f"/api/session/{duplicate_id}",
            json={"token": uuid.uuid4().hex + uuid.uuid4().hex, "nickname": "first DEVICE"},
        )
        self.assertEqual(duplicate.status_code, 409)

        unauthorized = self.client.get(
            f"/api/session/{owner['id']}",
            headers={"X-Device-ID": owner["id"], "X-Device-Token": "0" * 64},
        )
        self.assertEqual(unauthorized.status_code, 401)

    def test_device_nickname_can_be_changed_with_its_token(self):
        device = self.register_device("Before")
        renamed = self.client.post(
            f"/api/session/{device['id']}",
            json={"token": device["token"], "nickname": "After"},
        )
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.get_json()["nickname"], "After")

    def test_board_owner_can_rename_and_delete_board(self):
        owner = self.register_device("Board manager")
        board_id = owner["board_id"]
        renamed = self.client.put(
            f"/api/boards/{board_id}/name",
            json={"name": "Planning"},
            headers=owner["headers"],
        )
        self.assertEqual(renamed.status_code, 200)
        self.assertEqual(renamed.get_json()["name"], "Planning")
        self.assertEqual(
            self.client.get(f"/api/boards/{board_id}", headers=owner["headers"]).get_json()["name"],
            "Planning",
        )

        other = self.register_device("Not the owner")
        denied_rename = self.client.put(
            f"/api/boards/{board_id}/name",
            json={"name": "Not allowed"},
            headers=other["headers"],
        )
        denied_delete = self.client.delete(
            f"/api/boards/{board_id}",
            headers=other["headers"],
        )
        self.assertEqual(denied_rename.status_code, 403)
        self.assertEqual(denied_delete.status_code, 403)

        deleted = self.client.delete(f"/api/boards/{board_id}", headers=owner["headers"])
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(self.client.get(f"/api/boards/{board_id}", headers=owner["headers"]).status_code, 404)
        refreshed = self.client.get(f"/api/session/{owner['id']}", headers=owner["headers"]).get_json()
        self.assertFalse(any(board["id"] == board_id for board in refreshed["boards"]))

    def test_board_rename_rejects_empty_or_long_names(self):
        owner = self.register_device("Board name validation")
        board_id = owner["board_id"]
        for data in [{"name": " "}, {"name": "x" * 81}, ["not", "an", "object"]]:
            response = self.client.put(
                f"/api/boards/{board_id}/name",
                json=data,
                headers=owner["headers"],
            )
            self.assertEqual(response.status_code, 400)

    def test_legacy_notes_are_migrated_to_the_default_board(self):
        legacy_id = str(uuid.uuid4())
        legacy_notes = [{
            "id": str(uuid.uuid4()),
            "content": "Existing note",
            "x": 135,
            "y": 98,
            "color": "#85ffb1",
            "paint": [{"x": 12, "y": 14, "color": "#000000", "size": 10}],
        }]
        with open(os.path.join(self.data_dir.name, f"{legacy_id}.json"), "w", encoding="utf-8") as file:
            json.dump(legacy_notes, file)
        token = uuid.uuid4().hex + uuid.uuid4().hex
        registration = self.client.post(
            f"/api/session/{legacy_id}",
            json={"token": token, "nickname": "Migrated device"},
        )
        board_id = registration.get_json()["boards"][0]["id"]
        response = self.client.get(
            f"/api/boards/{board_id}",
            headers={"X-Device-ID": legacy_id, "X-Device-Token": token},
        )
        note = response.get_json()["items"][0]
        self.assertEqual(note["text"], "Existing note")
        self.assertEqual(note["color"], "#85ffb1")
        self.assertEqual(note["x"], 135)
        self.assertEqual(note["y"], 98)
        self.assertEqual(note["paint"][0]["x"], 12)

    def test_workspace_items_of_each_type_save_with_independent_positions(self):
        device = self.register_device("Infinite workspace")
        board_id = device["board_id"]
        board = self.client.get(f"/api/boards/{board_id}", headers=device["headers"]).get_json()
        items = [
            {"id": str(uuid.uuid4()), "kind": "note", "text": "Post-it", "x": -420, "y": 260,
             "color": "#fffb85", "paint": [], "width": 412, "height": 330},
            {"id": str(uuid.uuid4()), "kind": "list", "title": "Ideas", "x": 280, "y": -115,
             "cards": [{"id": str(uuid.uuid4()), "text": "List task", "image": None, "comments": []}]},
            {"id": str(uuid.uuid4()), "kind": "text", "text": "Free text", "x": 550, "y": 80},
            {"id": str(uuid.uuid4()), "kind": "task", "text": "Loose task", "x": 10, "y": 20,
             "color": "#fffb85", "paint": [], "comments": []},
            {"id": str(uuid.uuid4()), "kind": "image", "image": "data:image/jpeg;base64,/9j/AA==",
             "width": 320, "x": 740, "y": 30},
        ]
        response = self.client.put(
            f"/api/boards/{board_id}",
            json={
                "name": board["name"],
                "items": items,
                "paint": [{
                    "color": "#222222",
                    "size": 6,
                    "points": [{"x": -1200, "y": 240}, {"x": -1180, "y": 260}],
                }],
            },
            headers=device["headers"],
        )
        self.assertEqual(response.status_code, 200, response.get_json())
        stored = self.client.get(f"/api/boards/{board_id}", headers=device["headers"]).get_json()
        self.assertEqual(stored["items"], items)
        self.assertEqual(stored["lists"][0]["x"], 280)
        self.assertEqual(stored["paint"][0]["points"][0]["x"], -1200)

        invalid_paint = self.client.put(
            f"/api/boards/{board_id}",
            json={
                "name": board["name"],
                "items": items,
                "paint": [{
                    "color": "#222222",
                    "size": 6,
                    "points": [{"x": 1000001, "y": 0}],
                }],
            },
            headers=device["headers"],
        )
        self.assertEqual(invalid_paint.status_code, 400)

        invalid_items = copy.deepcopy(items)
        invalid_items[0]["width"] = 900
        invalid_size = self.client.put(
            f"/api/boards/{board_id}",
            json={"name": board["name"], "items": invalid_items},
            headers=device["headers"],
        )
        self.assertEqual(invalid_size.status_code, 400)

    def test_sticky_notes_keep_their_free_positions_and_reject_invalid_coordinates(self):
        device = self.register_device("Notes device")
        board_id = device["board_id"]
        board = self.client.get(f"/api/boards/{board_id}", headers=device["headers"]).get_json()
        note = {
            "id": str(uuid.uuid4()),
            "text": "Remember this",
            "x": 315,
            "y": 188,
            "color": "#fffb85",
            "paint": [],
        }
        saved = self.client.put(
            f"/api/boards/{board_id}",
            json={"name": board["name"], "lists": board["lists"], "notes": [note]},
            headers=device["headers"],
        )
        self.assertEqual(saved.status_code, 200)

        loaded = self.client.get(f"/api/boards/{board_id}", headers=device["headers"]).get_json()
        self.assertEqual(loaded["notes"], [note])

        note["x"] = -20
        invalid = self.client.put(
            f"/api/boards/{board_id}",
            json={"name": board["name"], "lists": board["lists"], "notes": [note]},
            headers=device["headers"],
        )
        self.assertEqual(invalid.status_code, 400)

    def test_private_board_requires_invitation_and_editor_can_update(self):
        owner = self.register_device("Board owner")
        viewer = self.register_device("Board viewer")
        board_id = owner["board_id"]

        denied = self.client.get(f"/api/boards/{board_id}", headers=viewer["headers"])
        self.assertEqual(denied.status_code, 403)
        invited = self.update_shares(owner, board_id, [{"nickname": "Board viewer", "role": "editor"}])
        self.assertEqual(invited.status_code, 200)

        access = self.client.get(f"/api/boards/{board_id}", headers=viewer["headers"])
        self.assertEqual(access.get_json()["role"], "editor")
        update = self.client.put(
            f"/api/boards/{board_id}",
            json={
                "name": "Shared board",
                "lists": [{"id": str(uuid.uuid4()), "title": "Doing", "kind": "list", "cards": []}],
            },
            headers=viewer["headers"],
        )
        self.assertEqual(update.status_code, 200)

    def test_workspace_background_defaults_to_dotted_and_accepts_only_supported_modes(self):
        owner = self.register_device("Background owner")
        board_id = owner["board_id"]
        initial = self.client.get(f"/api/boards/{board_id}", headers=owner["headers"])
        self.assertEqual(initial.get_json()["background"], "dotted")

        updated = self.update_shares(owner, board_id, [], background="lines")
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.get_json()["background"], "lines")
        self.assertEqual(
            self.client.get(f"/api/boards/{board_id}", headers=owner["headers"]).get_json()["background"],
            "lines",
        )

        invalid = self.update_shares(owner, board_id, [], background="grid")
        self.assertEqual(invalid.status_code, 400)
        malformed = self.update_shares(owner, board_id, [], background=["dotted"])
        self.assertEqual(malformed.status_code, 400)

    def test_viewer_cannot_edit_or_comment_but_commentator_can_comment(self):
        owner = self.register_device("Owner")
        viewer = self.register_device("Viewer")
        commentator = self.register_device("Commentator")
        board_id = owner["board_id"]
        card_id = str(uuid.uuid4())
        board_response = self.client.get(f"/api/boards/{board_id}", headers=owner["headers"])
        board = board_response.get_json()
        board["lists"][0]["cards"].append({
            "id": card_id, "text": "Task", "image": None, "comments": []
        })
        self.client.put(
            f"/api/boards/{board_id}",
            json={"name": board["name"], "lists": board["lists"]},
            headers=owner["headers"],
        )
        loose_task_id = str(uuid.uuid4())
        board = self.client.get(f"/api/boards/{board_id}", headers=owner["headers"]).get_json()
        board["items"].append({
            "id": loose_task_id,
            "kind": "task",
            "text": "Loose task",
            "x": -80,
            "y": 45,
            "color": "#fffb85",
            "paint": [],
            "comments": [],
        })
        self.client.put(
            f"/api/boards/{board_id}",
            json={"name": board["name"], "items": board["items"]},
            headers=owner["headers"],
        )
        self.update_shares(owner, board_id, [
            {"nickname": "Viewer", "role": "viewer"},
            {"nickname": "Commentator", "role": "commentator"},
        ])

        for device, expected_status in [(viewer, 403), (commentator, 403)]:
            response = self.client.put(
                f"/api/boards/{board_id}",
                json={"name": "Changed", "lists": board["lists"]},
                headers=device["headers"],
            )
            self.assertEqual(response.status_code, expected_status)

        viewer_comment = self.client.post(
            f"/api/boards/{board_id}/comments",
            json={"card_id": card_id, "text": "Hello"},
            headers=viewer["headers"],
        )
        self.assertEqual(viewer_comment.status_code, 403)
        added_comment = self.client.post(
            f"/api/boards/{board_id}/comments",
            json={"card_id": card_id, "text": "Looks good"},
            headers=commentator["headers"],
        )
        self.assertEqual(added_comment.status_code, 200)
        self.assertEqual(added_comment.get_json()["comment"]["author"], "Commentator")
        stored = self.client.get(f"/api/boards/{board_id}", headers=owner["headers"]).get_json()
        self.assertEqual(stored["lists"][0]["cards"][0]["comments"][0]["author"], "Commentator")
        loose_comment = self.client.post(
            f"/api/boards/{board_id}/comments",
            json={"card_id": loose_task_id, "text": "On the canvas"},
            headers=commentator["headers"],
        )
        self.assertEqual(loose_comment.status_code, 200)
        stored = self.client.get(f"/api/boards/{board_id}", headers=owner["headers"]).get_json()
        task = next(item for item in stored["items"] if item["id"] == loose_task_id)
        self.assertEqual(task["comments"][0]["text"], "On the canvas")

    def test_link_access_is_view_only_and_can_be_revoked(self):
        owner = self.register_device("Link owner")
        visitor = self.register_device("Link visitor")
        board_id = owner["board_id"]
        self.update_shares(owner, board_id, [], visibility="link")

        owner_board = self.client.get(f"/api/boards/{board_id}", headers=owner["headers"]).get_json()
        link = self.client.get(f"/api/boards/{board_id}?share={owner_board['share_token']}")
        self.assertEqual(link.status_code, 200)
        self.assertEqual(link.get_json()["role"], "viewer")

        write = self.client.put(
            f"/api/boards/{board_id}",
            json={"name": "No edit", "lists": owner_board["lists"]},
            headers=visitor["headers"],
        )
        self.assertEqual(write.status_code, 403)

        self.update_shares(owner, board_id, [], visibility="private")
        revoked = self.client.get(f"/api/boards/{board_id}?share={owner_board['share_token']}")
        self.assertEqual(revoked.status_code, 403)

    def test_valid_image_data_is_saved_and_invalid_image_data_is_rejected(self):
        owner = self.register_device("Image owner")
        board_id = owner["board_id"]
        image = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xfftest").decode("ascii")
        valid = self.client.put(
            f"/api/boards/{board_id}",
            json={
                "name": "Images",
                "lists": [{
                    "id": str(uuid.uuid4()),
                    "title": "Tasks",
                    "kind": "list",
                    "cards": [{"id": str(uuid.uuid4()), "text": "", "image": image}],
                }],
            },
            headers=owner["headers"],
        )
        self.assertEqual(valid.status_code, 200)

        invalid = self.client.put(
            f"/api/boards/{board_id}",
            json={
                "name": "Images",
                "lists": [{
                    "id": str(uuid.uuid4()),
                    "title": "Tasks",
                    "kind": "list",
                    "cards": [{"id": str(uuid.uuid4()), "text": "", "image": "data:image/svg+xml;base64,abc"}],
                }],
            },
            headers=owner["headers"],
        )
        self.assertEqual(invalid.status_code, 400)

        malformed = self.client.put(
            f"/api/boards/{board_id}",
            json={
                "name": "Images",
                "lists": [{
                    "id": str(uuid.uuid4()),
                    "title": "Tasks",
                    "kind": "list",
                    "cards": [{
                        "id": str(uuid.uuid4()),
                        "text": "",
                        "image": "data:image/jpeg;base64,not-base64",
                    }],
                }],
            },
            headers=owner["headers"],
        )
        self.assertEqual(malformed.status_code, 400)

    def test_missing_notes_return_empty_list(self):
        response = self.client.get(f"/notes/{self.device_id}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), [])

    def test_save_and_load_notes(self):
        notes = [{"id": str(uuid.uuid4()), "content": "Test", "x": 10, "y": 20}]
        save_response = self.client.post(
            f"/notes/{self.device_id}",
            json=notes,
        )
        self.assertEqual(save_response.status_code, 200)

        load_response = self.client.get(f"/notes/{self.device_id}")
        self.assertEqual(load_response.status_code, 200)
        self.assertEqual(load_response.get_json(), notes)

    def test_invalid_device_id_is_rejected(self):
        response = self.client.get("/notes/../notes")
        self.assertEqual(response.status_code, 404)

    def test_invalid_payload_is_rejected(self):
        response = self.client.post(
            f"/notes/{self.device_id}",
            json={"content": "not a list"},
        )
        self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()
