import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import chips  # noqa: E402
import session  # noqa: E402


@pytest.fixture
def edit(tmp_path: Path) -> session.Session:
    """A session on a private copy of the real edit chip."""
    chips.prepare(chips.EDIT)
    copy = tmp_path / chips.EDIT.filename
    shutil.copyfile(chips.EDIT.original, copy)
    return session.Session(chips.EDIT, copy)
