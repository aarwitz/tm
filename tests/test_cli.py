import importlib.machinery
import importlib.util
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
CLI = os.path.join(HERE, "..", "cli", "tm")


def load_cli():
    loader = importlib.machinery.SourceFileLoader("tm_cli", CLI)
    spec = importlib.util.spec_from_loader("tm_cli", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


tm = load_cli()


class TextArgTest(unittest.TestCase):
    def test_literal(self):
        self.assertEqual(tm.text_arg("hello"), "hello")
        self.assertIsNone(tm.text_arg(None))

    def test_file(self):
        with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as f:
            f.write("from a file")
        try:
            self.assertEqual(tm.text_arg("@" + f.name), "from a file")
        finally:
            os.remove(f.name)

    def test_missing_file(self):
        with self.assertRaises(tm.TmError):
            tm.text_arg("@/no/such/file.md")

    def test_stdin(self):
        with mock.patch.object(sys, "stdin", io.StringIO("piped")):
            self.assertEqual(tm.text_arg("-"), "piped")

    def test_lone_at_is_literal(self):
        self.assertEqual(tm.text_arg("@"), "@")


class RulesNoticeTest(unittest.TestCase):
    def test_same_version_is_quiet(self):
        self.assertIsNone(tm.rules_notice(str(tm.RULES_VERSION)))
        self.assertIsNone(tm.rules_notice(None))

    def test_newer_board(self):
        msg = tm.rules_notice(str(tm.RULES_VERSION + 1))
        self.assertIn("TM rules changed", msg)
        self.assertIn("tm rules", msg)
        self.assertIn("tm self-update", msg)

    def test_shown_once(self):
        tm._rules_notice_shown = False
        err = io.StringIO()
        with mock.patch.object(sys, "stderr", err):
            tm._note_rules({"X-TM-Rules": "99"})
            tm._note_rules({"X-TM-Rules": "99"})
        self.assertEqual(err.getvalue().count("TM rules changed"), 1)


class SelfUpdateTest(unittest.TestCase):
    def test_git_checkout_detected(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, ".git"))
            os.makedirs(os.path.join(d, "cli"))
            path = os.path.join(d, "cli", "tm")
            open(path, "w").close()
            self.assertTrue(tm.in_git_checkout(path))

    def test_installed_copy_not_a_checkout(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "tm")
            open(path, "w").close()
            self.assertFalse(tm.in_git_checkout(path))

    def test_refuses_in_checkout(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, ".git"))
            path = os.path.join(d, "tm")
            open(path, "w").close()
            with mock.patch.object(tm, "__file__", path), mock.patch.object(tm, "request") as req:
                with self.assertRaises(tm.TmError) as e:
                    tm.cmd_self_update(None)
                self.assertIn("git pull", str(e.exception))
                req.assert_not_called()

    def test_symlinked_skill_left_alone(self):
        with tempfile.TemporaryDirectory() as d:
            real = os.path.join(d, "real")
            os.makedirs(real)
            open(os.path.join(real, "SKILL.md"), "w").close()
            link = os.path.join(d, "tm")
            os.symlink(real, link)
            self.assertTrue(tm.skill_is_installed_copy(os.path.join(real, "SKILL.md")))
            self.assertFalse(tm.skill_is_installed_copy(os.path.join(link, "SKILL.md")))


class ChangesRequestedTest(unittest.TestCase):
    def test_newest_review_asks_for_changes(self):
        d = {"comments": [{"kind": "report", "created_at": "2026-01-01"},
                          {"kind": "review", "verdict": "changes", "created_at": "2026-01-02"}]}
        self.assertTrue(tm.changes_requested(d))

    def test_report_after_review_clears_it(self):
        d = {"comments": [{"kind": "review", "verdict": "changes", "created_at": "2026-01-02"},
                          {"kind": "report", "created_at": "2026-01-03"}]}
        self.assertFalse(tm.changes_requested(d))


class ParserTest(unittest.TestCase):
    def test_no_args_prints_help(self):
        out = io.StringIO()
        with mock.patch.object(sys, "stdout", out):
            self.assertEqual(tm.main([]), 0)
        self.assertIn("usage: tm", out.getvalue())

    def test_missing_board_is_a_clear_error(self):
        err = io.StringIO()
        with mock.patch.dict(os.environ, {"TM_BASE_URL": ""}), \
                mock.patch.object(tm, "CONFIG_PATH", "/no/such/config.json"), \
                mock.patch.object(sys, "stderr", err):
            self.assertEqual(tm.main(["whoami"]), 1)
        self.assertIn("TM_BASE_URL", err.getvalue())


if __name__ == "__main__":
    unittest.main()
