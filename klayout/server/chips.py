"""The two real chips of the demo, and the private copies the demo works on.

The sources belong to another project (DEMO_CHIP_ROOT) and are only ever
read. They are not committed here: on first use each one is copied into
`originals/`, and `work/` holds the copy that the demo opens and saves.
"""

from __future__ import annotations

import hashlib
import os
import shutil
from dataclasses import dataclass
from pathlib import Path

HERE = Path(__file__).resolve().parent
ORIGINALS = HERE / "originals"
WORK = HERE / "work"
SOURCE_ROOT = Path(os.environ.get("DEMO_CHIP_ROOT", HERE.parents[1] / "examples"))


@dataclass(frozen=True)
class Chip:
    key: str
    title: str
    source: str
    sha256: str
    editable: bool

    @property
    def filename(self) -> str:
        return Path(self.source).name

    @property
    def original(self) -> Path:
        return ORIGINALS / self.filename

    @property
    def working(self) -> Path:
        return WORK / self.filename


BIG = Chip(
    key="big",
    title="MAC array",
    source="albert-chip-demo/renders/mac_array.gds",
    sha256="b78c9945759c2a3966d72caea35d1d00c744c96b1ff9a02c9286b57390f18ea1",
    editable=False,
)
EDIT = Chip(
    key="edit",
    title="Waveform generator",
    source="chip/layout/waveform_gen.gds",
    sha256="434d2bfdc54bebec579cf1aeef95294f8303e5afdcb6ee060204111f4976ed29",
    editable=True,
)
# the big one is not in this repository: it shows only where DEMO_CHIP_ROOT has it
CHIPS = tuple(c for c in (BIG, EDIT) if c.original.is_file() or (SOURCE_ROOT / c.source).is_file())


def _digest(path: Path) -> str:
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def prepare(chip: Chip) -> None:
    """Fill `originals/` once and make sure a working copy exists."""
    if not chip.original.is_file():
        source = SOURCE_ROOT / chip.source
        if not source.is_file():
            raise SystemExit(f"demo chip not found: {source}")
        chip.original.parent.mkdir(parents=True, exist_ok=True)
        part = chip.original.with_suffix(".part")
        shutil.copyfile(source, part)
        part.replace(chip.original)
        if _digest(chip.original) != chip.sha256:
            print(f"note: {source} changed since the demo was rehearsed")
    if not chip.working.is_file():
        restore(chip)


def restore(chip: Chip) -> None:
    """Put the starting file back."""
    chip.working.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(chip.original, chip.working)


def reset() -> None:
    for chip in CHIPS:
        prepare(chip)
        restore(chip)


if __name__ == "__main__":
    reset()
    print("demo chips are back at their starting state")
