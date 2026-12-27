"""python3 plots/sims/board/test_no_deck.py: a project without a board deck is told so, not failed."""

import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
sys.dont_write_bytecode = True
loader = SourceFileLoader("serve", str(Path(__file__).resolve().parent / "serve"))
spec = spec_from_loader("serve", loader)
assert spec
serve = module_from_spec(spec)
loader.exec_module(serve)


class NoDeck(unittest.TestCase):
    def test_run_says_there_is_no_board_simulation(self) -> None:
        with tempfile.TemporaryDirectory() as made, socket.socket() as free:
            design = Path(made)
            (design / "design.json").write_text(json.dumps({"source_commit": "0" * 40}))
            serve.simulate = lambda design: []  # the chip half needs the chip tools
            free.bind(("127.0.0.1", 0))
            port = free.getsockname()[1]
            free.close()
            listening = serve.server(design, port)
            threading.Thread(target=listening.serve_forever, daemon=True).start()
            try:
                said = subprocess.run(
                    [sys.executable, "-B", "-c", "import console; console.sims()"],
                    cwd=REPO / "code_editor", capture_output=True, text=True, timeout=60, check=True,
                    env={**os.environ, "ROCKETEDA_PROJECT": made, "ROCKET_SIMS_PORT": str(port)},
                ).stdout
            finally:
                listening.shutdown()
                listening.server_close()
            self.assertIn("No board simulation: this project has no circuit deck.", said)
            self.assertNotIn("ModuleNotFoundError", said)
            self.assertNotIn("FAILED", said)
            self.assertFalse((design / "sims/board.json").exists())


if __name__ == "__main__":
    unittest.main()
