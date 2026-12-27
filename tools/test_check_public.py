"""python3 tools/test_check_public.py: each rule turns a push red."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

CHECK = Path(__file__).resolve().parent / "check-public"


def run(root, *args, **env):
    return subprocess.run(args, cwd=root, capture_output=True, text=True, env={**os.environ, **env})


class Rules(unittest.TestCase):
    def check(self, files=None, message="a change", words="secretname\n", **env):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "repo"
            root.mkdir()
            git = lambda *a: run(root, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", *a)
            git("init", "-q")
            (root / "base").write_text("base\n")
            git("add", "-A")
            git("commit", "-qm", "base")
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            for name, text in (files or {"a.txt": "hello\n"}).items():
                (root / name).write_text(text)
            git("add", "-A")
            git("commit", "-qm", message)
            listed = Path(tmp) / "words"
            if words is not None:
                listed.write_text(words)
            return run(root, str(CHECK), CHECK_WORDS=str(listed), **env)

    def red(self, expected, **kw):
        done = self.check(**kw)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn(expected, done.stdout)

    def test_clean_is_ok(self):
        done = self.check()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_no_word_list_is_not_ok(self):
        self.red("no list of private words", words=None)

    def test_key(self):
        self.red("key or token", files={"a.py": "k = 'sk-" + "a1" * 15 + "'\n"})

    def test_home_path(self):
        self.red("home folder path", files={"a.py": "p = '/home/" + "somebody/x'\n"})

    def test_a_repo_folder_called_home_passes(self):
        done = self.check(files={"a.ts": "import x from 'designer/src/home/launcher_tiles.tsx';\n"})
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_email(self):
        self.red("e-mail address", files={"a.md": "write to a.person@" + "mail-host.org\n"})

    def test_private_word_in_a_file_and_in_a_message(self):
        self.red("private word", files={"a.md": "made for SecretName\n"})
        self.red("message: private word", message="for secretname")

    def test_design_file(self):
        self.red("design file", files={"b.kicad_pcb": "(kicad_pcb)\n"})

    def test_removed_later_is_still_published(self):
        self.red("key or token", files={"a.py": "password = '" + "x9" * 10 + "'\n"})

    def test_big_file_is_listed(self):
        self.assertIn("over 5 MB", self.check(files={"big.bin": "0" * (5 * 1024 * 1024 + 1)}).stdout)


if __name__ == "__main__":
    unittest.main()
