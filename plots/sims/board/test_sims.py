"""cd app/sims && python3 -m unittest test_sims   (needs ngspice, iverilog, numpy)

The board tests run board.py with the toolchain's Python: source the toolchain's
env.sh first, or set ROCKETEDA_BOARD_PYTHON.

Runs on a throwaway copy of the design; the real decks must pass, and a changed
resistor must be caught by the design's own check.
"""

import importlib.machinery
import importlib.util
import json
import sys
import tempfile
import threading
import unittest
import unittest.mock
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import prepare  # noqa: E402

loader = importlib.machinery.SourceFileLoader("sims_serve", str(HERE / "serve"))
serve = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
loader.exec_module(serve)


class SimulationTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory(prefix="rocketeda-test-")
        self.addCleanup(folder.cleanup)
        self.design = Path(folder.name)
        prepare.DESIGN = self.design
        commit = prepare.copy_sources()
        (self.design / "design.json").write_text(json.dumps({"source_commit": commit}))

    def results(self) -> dict:
        serve.run(self.design, "chip")
        return json.loads((self.design / "sims/chip.json").read_text())

    def test_the_design_decks_run_and_pass(self) -> None:
        record = self.results()
        self.assertNotIn("error", record)
        dac, saw, sine = record["runs"]
        self.assertIn("Run on this computer", dac["source"])
        self.assertEqual(dac["status"], "pass")
        self.assertIn("Largest step error 0.22 of one step, limit 1", dac["summary"])
        self.assertIn("Transistor-level", dac["parts"])
        # ideal parts never earn a PASS badge
        self.assertEqual([saw.get("status"), sine.get("status")], [None, None])
        self.assertTrue(all("Ideal parts, sanity check" in run["parts"] for run in (saw, sine)))
        self.assertEqual(record["recorded"][0]["status"], "fail")

    def test_a_changed_resistor_is_caught(self) -> None:
        deck = self.design / "source/design/analog/rc_filter.spice"
        deck.write_text(deck.read_text().replace("Rfilt=1k", "Rfilt=10k"))
        record = self.results()
        self.assertEqual([run.get("status") for run in record["runs"]], ["pass", "fail", None])

    def test_without_xschem_the_recorded_result_is_shown_as_recorded_without_a_pass(self) -> None:
        which = serve.shutil.which
        with unittest.mock.patch.object(serve.shutil, "which", lambda n: None if n == "xschem" else which(n)):
            record = self.results()
        dac = record["runs"][0]
        self.assertIn("Recorded on 3 Nov 2026, not run now", dac["title"])
        self.assertNotIn("status", dac)
        self.assertIn("xschem is not installed", dac["why_recorded"])
        self.assertIn("0.22 of one step", dac["summary"])

    def test_without_xschem_a_changed_source_gets_no_recorded_result(self) -> None:
        deck = self.design / "source/design/analog/rc_filter.spice"
        deck.write_text(deck.read_text() + "* edited\n")
        which = serve.shutil.which
        with unittest.mock.patch.object(serve.shutil, "which", lambda n: None if n == "xschem" else which(n)):
            record = self.results()
        self.assertNotIn("runs", record)
        self.assertNotIn("recorded", record)
        self.assertIn("xschem is not installed", record["error"])

    def test_a_broken_converter_schematic_fails_the_run_and_stays_marked(self) -> None:
        self.results()
        schematic = self.design / "source/design/analog/xschem/r2r_dac8_pdk.sch"
        schematic.write_text(schematic.read_text().replace("sky130_fd_pr", "sky130_fd_px", 1))
        record = self.results()
        self.assertNotIn("runs", record)
        self.assertNotIn("recorded", record)
        self.assertEqual(record["error"], "AssertionError: unresolved symbols in netlist")
        self.assertIn("design/analog/xschem/r2r_dac8_pdk.sch", serve.stale(self.design, "chip", record))
        self.assertEqual(serve.note(self.design, "chip"), "The last simulation run failed.")

    def test_a_broken_digital_source_fails_the_run(self) -> None:
        verilog = self.design / "source/design/digital/waveform_gen.v"
        verilog.write_text(verilog.read_text().replace("endmodule", "endmodul", 1))
        record = self.results()
        self.assertNotIn("runs", record)
        self.assertIn("error", record["error"].lower())

    def test_a_broken_board_deck_fails_the_run(self) -> None:
        deck = self.design / "source-board/linear.cir"
        deck.write_text(deck.read_text() + "Xbroken vin vout nosuchpart\n")
        record = self.board()
        self.assertNotIn("runs", record)
        self.assertNotIn("\n", record["error"])

    def board(self) -> dict:
        serve.run(self.design, "board")
        return json.loads((self.design / "sims/board.json").read_text())

    def test_the_board_run_says_it_is_a_simplified_model_and_earns_no_pass(self) -> None:
        record = self.board()
        self.assertNotIn("error", record)
        (run,) = record["runs"]
        self.assertTrue(run["parts"].startswith("Simplified behavioural model"))
        self.assertIn("NOT the AP2112K", run["parts"])
        self.assertEqual(run["summary"], "Within the example limits, simplified model.")
        self.assertNotIn("status", run)
        self.assertEqual([plot["y"] for plot in run["plots"]], ["VOUT, volts", "load, mA"])
        load = [point[1] for point in run["plots"][1]["series"][0]["points"]]
        self.assertAlmostEqual(max(load), 300, delta=1)

    def test_a_weaker_regulator_is_outside_the_board_limits(self) -> None:
        demo = self.design / "source-board/demo.json"
        demo.write_text(demo.read_text().replace('"ILIM": 0.8', '"ILIM": 0.2'))
        (run,) = self.board()["runs"]
        self.assertEqual(run["status"], "fail")
        self.assertIn("Outside the example limits", run["summary"])

    def test_an_edited_source_makes_the_run_older_than_the_source(self) -> None:
        before = serve.inputs(self.design, "board")
        self.board()
        deck = self.design / "source-board/linear.cir"
        deck.write_text(deck.read_text() + "* edited\n")
        after = serve.inputs(self.design, "board")
        self.assertEqual([name for name in before if before[name] != after[name]], ["linear.cir"])
        self.assertNotIn("main.ato", after)

    def test_the_page_answers_while_the_first_runs_are_still_going(self) -> None:
        release = threading.Event()
        listening = serve.server(self.design, 0)
        port = listening.server_address[1]
        listening.server_close()
        listening = serve.server(self.design, port)
        threading.Thread(target=listening.serve_forever, daemon=True).start()
        self.addCleanup(listening.server_close)
        self.addCleanup(listening.shutdown)

        def ask(path: str) -> dict:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=5) as answer:
                return json.load(answer)

        with unittest.mock.patch.object(serve, "run", lambda design, tab: release.wait(20)):
            thread = serve.start_first_runs(self.design)
            self.assertIn("Running", ask("/data?tab=chip")["nothing"])
            self.assertTrue(ask("/info?tab=board")["checking"])
            release.set()
            thread.join(20)
        self.assertFalse(ask("/info?tab=board")["checking"])

    def test_the_page_takes_its_colours_from_the_apps_theme(self) -> None:
        listening = serve.server(self.design, 0)
        port = listening.server_address[1]
        listening.server_close()
        listening = serve.server(self.design, port)
        threading.Thread(target=listening.serve_forever, daemon=True).start()
        self.addCleanup(listening.server_close)
        self.addCleanup(listening.shutdown)

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/theme.css", timeout=5) as answer:
            self.assertEqual(answer.headers.get_content_type(), "text/css")
            self.assertEqual(answer.read(), (serve.HERE.parent / "ziro/src/theme.css").read_bytes())


class ProjectLinksTest(unittest.TestCase):
    """The Test Results window's copy of the design is reused from one project to the next."""

    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory(prefix="rocketeda-test-")
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.design = self.root / "design"
        path = HERE.parent / "ziro/src/tests/sims.py"
        spec = importlib.util.spec_from_file_location("ziro_sims", path)
        assert spec and spec.loader
        self.links = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.links)

    def project(self, name: str, *files: str) -> Path:
        source = self.root / name / "source"
        source.mkdir(parents=True)
        for file in files:
            (source / file).write_text(f"// {name}\n")
        return source.parent

    def digital(self, name: str) -> Path:
        return self.design / "source/design/digital" / name

    def test_an_earlier_projects_link_is_not_simulated_for_the_next(self) -> None:
        self.links.make(self.project("first", "waveform_gen.v", "sine_rom.v"), self.design)
        second = self.project("second", "waveform_gen.v")
        self.assertEqual(self.links.make(second, self.design), ["waveform_gen.v"])
        self.assertEqual(self.digital("waveform_gen.v").read_text(), "// second\n")
        self.assertFalse(self.digital("sine_rom.v").is_symlink())
        self.assertNotIn("first", self.digital("sine_rom.v").read_text())

    def test_a_vanished_project_is_not_written_into(self) -> None:
        first = self.project("first", "waveform_gen.v")
        self.links.make(first, self.design)
        (first / "source/waveform_gen.v").unlink()
        self.assertEqual(self.links.make(self.project("second"), self.design), [])
        self.assertFalse((first / "source/waveform_gen.v").exists())
        self.assertTrue(self.digital("waveform_gen.v").is_file())


if __name__ == "__main__":
    unittest.main()
