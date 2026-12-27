# SPDX-License-Identifier: GPL-3.0-or-later
"""The engine bridge finds the layout editor's KLayout by itself.

    uv run --project klayout/server python engine/bridge/test_klayout_path.py
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BRIDGE = Path(__file__).resolve().parent


class KLayoutPathTest(unittest.TestCase):
    def test_klayout_imports_without_the_variable(self) -> None:
        with tempfile.TemporaryDirectory() as stubs:
            package = Path(stubs) / "rocket_engine"
            (package / "interfaces").mkdir(parents=True)
            (package / "__init__.py").write_text("")
            (package / "composition.py").write_text("class Engine:\n    def __init__(self, *args): pass\n")
            (package / "interfaces/__init__.py").write_text("")
            (package / "interfaces/pdks.py").write_text("list_pdks = resolve_deck = None\n")
            code = f"import sys; sys.path[:0] = [{stubs!r}, {str(BRIDGE)!r}]; import engine, klayout.db"
            # the base interpreter has no KLayout of its own, as the engine's Python has none
            run = subprocess.run(
                [sys._base_executable, "-I", "-B", "-c", code],
                env={"ROCKET_ENGINE": stubs}, capture_output=True, text=True,
            )
            self.assertEqual(run.returncode, 0, run.stderr)


if __name__ == "__main__":
    unittest.main()
