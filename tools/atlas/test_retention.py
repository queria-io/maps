import os
import unittest
from unittest.mock import patch

import release


class RetentionTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"ATLAS_BUCKET": "test-bucket"}))
        self.state = {
            "active": release.ROOT + "3-1/pair.json",
            "previous": release.ROOT + "2-1/pair.json",
        }
        self.pairs = {
            key: {
                kind: {"key": key.removesuffix("pair.json") + kind + ".pmtiles"}
                for kind in ("world", "detail")
            }
            for key in self.state.values()
        }
        self.pointer = self.enterContext(
            patch.object(release, "current", return_value=(self.state, "v3"))
        )
        self.enterContext(
            patch.object(release, "read", side_effect=lambda k: (self.pairs[k], "tag"))
        )
        self.enterContext(patch.object(release, "verify_pair", return_value="20260101"))
        self.store = self.enterContext(patch.object(release, "client")).return_value
        self.stale = [
            "1-1/world.pmtiles",
            "1-1/detail.pmtiles",
            "1-1/pair.json",
            "0-2/world.pmtiles",
        ]
        keys = [
            *self.stale,
            "current.json",
            "1-1/archive.txt",
            "1-1/nested/world.pmtiles",
            "backup/pair.json",
            "1-1/world.pmtiles.tmp",
            "1-1-2/detail.pmtiles",
        ]
        for n in (2, 3):
            keys.extend(
                [
                    f"{n}-1/{name}"
                    for name in ("world.pmtiles", "detail.pmtiles", "pair.json")
                ]
            )
        entries = [
            {"Key": release.ROOT + k, "ETag": f'"{i}"'} for i, k in enumerate(keys)
        ]
        self.store.get_paginator.return_value.paginate.return_value = [
            {"Contents": entries[:2]},
            {"Contents": entries[2:]},
        ]

    def test_only_obsolete_and_partial_generations_are_removed(self):
        release.prune(self.state, "v3")
        self.assertCountEqual(
            [c.kwargs["Key"] for c in self.store.delete_object.call_args_list],
            [release.ROOT + k for k in self.stale],
        )

    def test_rollback_protects_both_generations(self):
        self.state["active"], self.state["previous"] = (
            self.state["previous"],
            self.state["active"],
        )
        release.prune(self.state, "v3")
        self.assertCountEqual(
            [c.kwargs["Key"] for c in self.store.delete_object.call_args_list],
            [release.ROOT + k for k in self.stale],
        )

    def test_shared_world_is_retained(self):
        shared = release.ROOT + "1-1/world.pmtiles"
        self.pairs[self.state["previous"]]["world"]["key"] = shared
        release.prune(self.state, "v3")
        self.assertNotIn(
            shared, [c.kwargs["Key"] for c in self.store.delete_object.call_args_list]
        )

    def test_pointer_changed_before_cleanup(self):
        self.pointer.return_value = (self.state, "v4")
        with self.assertRaises(RuntimeError):
            release.prune(self.state, "v3")
        self.store.delete_object.assert_not_called()

    def test_first_generation_does_not_trigger_cleanup(self):
        self.state["previous"] = None
        release.prune(self.state, "v3")
        self.store.delete_object.assert_not_called()

    def test_selection_changes_midway(self):
        self.pointer.side_effect = [
            (self.state, "v3"),
            (self.state, "v3"),
            (self.state, "v4"),
        ]
        with self.assertRaises(RuntimeError):
            release.prune(self.state, "v3")
        self.store.delete_object.assert_called_once()
        self.assertEqual(
            self.store.delete_object.call_args.kwargs["Key"],
            release.ROOT + "1-1/pair.json",
        )

    def test_bad_restore_target_prevents_deletion(self):
        with (
            patch.object(release, "verify_pair", side_effect=["20260101", OSError]),
            self.assertRaises(OSError),
        ):
            release.prune(self.state, "v3")
        self.store.delete_object.assert_not_called()

    def test_cleanup_can_resume_after_storage_failure(self):
        self.store.delete_object.side_effect = [None, OSError]
        with self.assertRaises(OSError):
            release.prune(self.state, "v3")
        self.store.delete_object.reset_mock(side_effect=True)
        pages = self.store.get_paginator.return_value.paginate.return_value
        for page in pages:
            page["Contents"] = [
                x for x in page["Contents"] if not x["Key"].endswith("1-1/pair.json")
            ]
        release.prune(self.state, "v3")
        self.assertCountEqual(
            [c.kwargs["Key"] for c in self.store.delete_object.call_args_list],
            [release.ROOT + k for k in self.stale if not k.endswith("pair.json")],
        )
