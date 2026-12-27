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
    def check(self, files=None, message="a change", words="secretname\n", author="t@example.com", originals=(), **env):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "repo"
            root.mkdir()
            git = lambda *a, who="t@example.com": run(root, "git", "-c", "user.name=t", "-c", f"user.email={who}", *a)
            git("init", "-q")
            (root / "base").write_text("base\n")
            git("add", "-A")
            git("commit", "-qm", "base")
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            for name, text in (files or {"a.txt": "hello\n"}).items():
                (root / name).write_text(text)
            git("add", "-A")
            if originals:
                (root / "tools").mkdir()
                blobs = [run(root, "git", "hash-object", name).stdout.strip() for name in originals]
                (root / "tools" / "original-blobs.txt").write_text("\n".join(blobs) + "\n")
                git("add", "-A")
            git("commit", "-qm", message, who=author)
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

    def test_an_unchanged_upstream_file_may_keep_its_address(self):
        files = {"up.toml": "a.person@" + "mail-host.org\n"}
        done = self.check(files=files, originals=["up.toml"])
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_an_author_address_not_yet_public(self):
        self.red("author or committer", author="new@example.com")

    def merged(self, extra):
        """A merge that brings in a listed upstream commit, plus whatever `extra` slips into the merge itself."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "repo"
            root.mkdir()
            git = lambda *a: run(root, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", *a)

            def commit(name, text):
                (root / name).parent.mkdir(exist_ok=True)
                (root / name).write_text(text)
                git("add", "-A")
                git("commit", "-qm", name.replace("/", " "))

            git("init", "-q", "-b", "trunk")
            commit("base", "base\n")
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            git("checkout", "-qb", "side")
            commit("ours", "ours\n")
            git("checkout", "-q", "trunk")
            commit("up.md", "made for SecretName\n")
            upstream = git("rev-parse", "HEAD").stdout.strip()
            commit("tools/pristine-commits.txt", f"{upstream} upstream, unmodified\n")
            git("checkout", "-q", "side")
            git("merge", "-q", "--no-commit", "--no-ff", "trunk")
            commit("merge/note", extra)
            listed = Path(tmp) / "words"
            listed.write_text("secretname\n")
            return run(root, str(CHECK), CHECK_WORDS=str(listed))

    def test_a_merge_is_not_blamed_for_what_it_brings_in(self):
        done = self.merged("fine\n")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)

    def test_what_a_merge_itself_adds_is_checked(self):
        done = self.merged("for SecretName\n")
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("private word", done.stdout)

    def test_design_file(self):
        self.red("design file", files={"b.kicad_pcb": "(kicad_pcb)\n"})

    def test_removed_later_is_still_published(self):
        self.red("key or token", files={"a.py": "password = '" + "x9" * 10 + "'\n"})

    def test_a_home_path_in_an_old_published_commit_is_still_found(self):
        """The file was published long ago and is still in HEAD's tree: nothing new to walk, the tree scan must fail."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "repo"
            root.mkdir()
            git = lambda *a: run(root, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", *a)
            git("init", "-q")
            (root / "old.py").write_text("p = '/ho" + "me/someone/x'\n")
            git("add", "-A")
            git("commit", "-qm", "old commit")
            (root / "later.txt").write_text("clean\n")
            git("add", "-A")
            git("commit", "-qm", "clean commit")
            git("update-ref", "refs/remotes/origin/main", "HEAD")
            listed = Path(tmp) / "words"
            listed.write_text("secretname\n")
            done = run(root, str(CHECK), CHECK_WORDS=str(listed), HOME="/ho" + "me/someone")
            self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
            self.assertIn("HEAD old.py: home folder path", done.stdout)

    def test_big_file_is_listed(self):
        self.assertIn("over 5 MB", self.check(files={"big.bin": "0" * (5 * 1024 * 1024 + 1)}).stdout)


if __name__ == "__main__":
    unittest.main()
