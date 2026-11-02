"""End-to-end checks for the standalone universal model viewer."""

import math
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import urllib.parse
from pathlib import Path

from playwright.sync_api import sync_playwright

import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from build_standalone import build_standalone  # noqa: E402
from serve import make_server  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "tests" / "fixtures"


def distance(first, second):
    return math.dist(first, second)


class UniversalViewerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.standalone = build_standalone(Path(cls.temp.name) / "index.html")
        build_standalone(ROOT / "index.html")

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_standalone_html_is_self_contained(self):
        document = self.standalone.read_text(encoding="utf-8")
        self.assertNotIn('type="module"', document)
        self.assertNotIn('src="./vendor', document)
        self.assertIn("viewerDebug", document)

    def test_file_picker_explode_and_drag_in_real_browser(self):
        errors = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(self.standalone.resolve().as_uri())
            page.set_input_files(
                "#file-input",
                [str(FIXTURES / "cube_a.stl"), str(FIXTURES / "cube_b.stl")],
            )
            page.wait_for_function("window.viewerDebug.partCount() === 2", timeout=20000)
            names = page.evaluate("window.viewerDebug.partNames()")
            self.assertEqual(names, ["cube_a.stl", "cube_b.stl"])
            before = distance(
                page.evaluate("window.viewerDebug.partCenter('cube_a.stl')"),
                page.evaluate("window.viewerDebug.partCenter('cube_b.stl')"),
            )
            page.locator("#explode-slider").fill("100")
            after = distance(
                page.evaluate("window.viewerDebug.partCenter('cube_a.stl')"),
                page.evaluate("window.viewerDebug.partCenter('cube_b.stl')"),
            )
            self.assertGreater(after, before * 1.5)
            page.locator("#explode-slider").fill("0")
            page.get_by_role("button", name="cube_b.stl").click()
            self.assertEqual(page.evaluate("window.viewerDebug.selected()"), "part-1")
            page.locator("#move-toggle").click()
            point = page.evaluate("window.viewerDebug.screen('cube_b.stl')")
            center_before = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            page.mouse.move(point[0], point[1])
            page.mouse.down()
            page.mouse.move(point[0] + 70, point[1] - 40, steps=10)
            page.mouse.up()
            center_after = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            self.assertGreater(distance(center_before, center_after), 5.0)
            page.get_by_role("button", name="复位选中").click()
            reset = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            self.assertLess(distance(reset, center_before), 1e-6)
            page.evaluate(
                "p => window.viewerDebug.loadPath(p)", "/tmp/any-model.stl"
            )
            page.wait_for_selector("#load-state:not([hidden])")
            self.assertIn("serve.py", page.locator("#load-state").inner_text())
            page.locator("#load-state").click()
            self.assertTrue(page.locator("#load-state").is_hidden())
            self.assertFalse(errors, errors)
            browser.close()

    def test_absolute_path_load_over_local_server(self):
        server = make_server(0, str(ROOT))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    headless=True,
                    args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
                )
                page = browser.new_page()
                page.goto(f"http://127.0.0.1:{port}/")
                page.evaluate(
                    "path => window.viewerDebug.loadPath(path)",
                    str(FIXTURES / "wedge.obj"),
                )
                page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
                browser.close()
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(
                    f"http://127.0.0.1:{port}/__fs__/{urllib.parse.quote(str(ROOT / 'serve.py'))}"
                )
            self.assertEqual(caught.exception.code, 403)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
