import unittest
from unittest.mock import patch

import release


class PairTest(unittest.TestCase):
    def test_missing_member_keeps_previous(self):
        with (
            patch.object(release, "verify_pair", side_effect=ValueError),
            patch.object(release, "put") as put,
            self.assertRaises(ValueError),
        ):
            release.switch({"active": "old"}, "version", "broken")
        put.assert_not_called()

    def test_stale_pointer_fails(self):
        with (
            patch.object(release, "verify_pair", return_value="20260101"),
            patch.object(release, "put", side_effect=RuntimeError) as put,
            self.assertRaises(RuntimeError),
        ):
            release.switch({"active": "old"}, "version", "new")
        put.assert_called_once_with(
            release.CURRENT, {"active": "new", "previous": "old"}, "version"
        )

    def test_exercise(self):
        old = {"active": "old", "previous": None}
        new = {"active": "new", "previous": "old"}
        back = {"active": "old", "previous": "new"}
        with (
            patch.object(release, "verify_pair", return_value="20260101"),
            patch.object(release, "generation", return_value="gen/"),
            patch.object(release, "current", return_value=(old, "v1")),
            patch.object(release, "put"),
            patch.object(
                release, "switch", side_effect=[(new, "v2"), (back, "v3"), (new, "v4")]
            ) as switch,
        ):
            release.publish({"date": "20260102"}, True)
        self.assertEqual(
            [c.args[2] for c in switch.call_args_list], ["gen/pair.json", "old", "new"]
        )
