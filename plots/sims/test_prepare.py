"""python3 plots/sims/test_prepare.py: every file the simulations read is in this repository."""

import tempfile
import unittest
from pathlib import Path

import prepare


class Prepare(unittest.TestCase):
    def test_copies_every_input_from_the_repository(self) -> None:
        with tempfile.TemporaryDirectory() as made:
            prepare.DESIGN = Path(made)
            self.assertEqual(prepare.copy_sources(), prepare.COMMIT)
            for name in prepare.FILES:
                self.assertTrue((Path(made) / "source" / name).is_file(), name)
            for place in prepare.RECORDED.values():
                self.assertTrue((Path(made) / place).is_file(), place)


if __name__ == "__main__":
    unittest.main()
