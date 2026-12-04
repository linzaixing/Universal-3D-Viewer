"""End-to-end checks for the standalone universal model viewer."""

import math
import struct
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
            self.assertIn("mm", page.locator("#explode-output").inner_text())
            # Repeated slider adjustments must be deterministic (no recursive drift)
            page.locator("#explode-slider").fill("50")
            page.locator("#explode-slider").fill("100")
            after_repeat = distance(
                page.evaluate("window.viewerDebug.partCenter('cube_a.stl')"),
                page.evaluate("window.viewerDebug.partCenter('cube_b.stl')"),
            )
            self.assertAlmostEqual(after, after_repeat, places=3)
            # Axial explosion mode along X
            page.select_option("#explode-mode", "x")
            axial_dist = distance(
                page.evaluate("window.viewerDebug.partCenter('cube_a.stl')"),
                page.evaluate("window.viewerDebug.partCenter('cube_b.stl')"),
            )
            self.assertGreater(axial_dist, before * 1.5)
            page.select_option("#explode-mode", "radial-prop")
            # Mouse wheel zoom while exploded must keep relative part positions invariant
            page.mouse.move(700, 400)
            for _ in range(4):
                page.mouse.wheel(0, -250)
                page.wait_for_timeout(40)
            after_zoom = distance(
                page.evaluate("window.viewerDebug.partCenter('cube_a.stl')"),
                page.evaluate("window.viewerDebug.partCenter('cube_b.stl')"),
            )
            self.assertAlmostEqual(after, after_zoom, places=4)
            page.locator("#fit-view").click()
            page.wait_for_timeout(150)
            page.locator("#explode-slider").fill("0")
            page.get_by_role("button", name="cube_b.stl", exact=True).click()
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
            # Test reset-all updates explode output & distance too
            page.locator("#explode-slider").fill("80")
            page.get_by_role("button", name="全部复位").click()
            self.assertEqual(page.evaluate("window.viewerDebug.explode()"), 0)
            self.assertEqual(page.evaluate("window.viewerDebug.explodeDistanceMm()"), 0.0)
            self.assertIn("0% · 0.00 mm", page.locator("#explode-output").inner_text())
            page.evaluate(
                "p => window.viewerDebug.loadPath(p)", "/tmp/any-model.stl"
            )
            page.wait_for_selector("#load-state:not([hidden])")
            self.assertIn("serve.py", page.locator("#load-state").inner_text())
            page.locator("#load-state").click()
            self.assertTrue(page.locator("#load-state").is_hidden())
            self.assertFalse(errors, errors)
            browser.close()

    def test_single_multibody_stl_splits_and_explodes(self):
        v8_stl = ROOT / "models" / "v8_assembly_34deg.stl"
        if not v8_stl.is_file():
            self.skipTest("v8_assembly_34deg.stl missing")
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.goto(self.standalone.resolve().as_uri())
            page.set_input_files("#file-input", [str(v8_stl)])
            page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
            page.locator("#split-parts").click()
            page.wait_for_function("window.viewerDebug.partCount() > 1", timeout=20000)
            count = page.evaluate("window.viewerDebug.partCount()")
            self.assertGreater(count, 1)
            names = page.evaluate("window.viewerDebug.partNames()")
            c0_before = page.evaluate("window.viewerDebug.partCenter(window.viewerDebug.partNames()[0])")
            page.locator("#explode-slider").fill("100")
            c0_after = page.evaluate("window.viewerDebug.partCenter(window.viewerDebug.partNames()[0])")
            self.assertGreater(distance(c0_before, c0_after), 5.0)
            browser.close()

    def test_gaussian_ply_sh4_detection_and_render(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            ply_path = Path(tmpdir) / "test_sh4.ply"
            rest_names = "".join(f"property float f_rest_{i}\n" for i in range(72))
            header = (
                "ply\nformat binary_little_endian 1.0\n"
                "element vertex 2\n"
                "property float x\nproperty float y\nproperty float z\n"
                "property float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\n"
                f"{rest_names}"
                "property float opacity\n"
                "property float scale_0\nproperty float scale_1\nproperty float scale_2\n"
                "property float rot_0\nproperty float rot_1\nproperty float rot_2\nproperty float rot_3\n"
                "end_header\n"
            ).encode("ascii")
            rows = []
            for px, fdc in ((-1.5, (1.5, -1.0, -1.0)), (1.5, (-1.0, 1.5, -1.0))):
                rest = [0.0] * 72
                rest[0] = 0.35
                row = [px, 0.0, 0.0, *fdc, *rest, 2.5, -1.5, -1.5, -1.5, 1.0, 0.0, 0.0, 0.0]
                rows.append(struct.pack("<" + "f" * len(row), *row))
            ply_path.write_bytes(header + b"".join(rows))

            errors = []
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    headless=True,
                    args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
                )
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(self.standalone.resolve().as_uri())
                page.set_input_files("#file-input", [str(ply_path)])
                page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
                self.assertTrue(page.evaluate("window.viewerDebug.isGaussianPart('test_sh4.ply')"))
                self.assertEqual(page.evaluate("window.viewerDebug.partMaxShDegree('test_sh4.ply')"), 4)
                self.assertEqual(page.evaluate("window.viewerDebug.partShDegree('test_sh4.ply')"), 4)
                self.assertEqual(page.evaluate("window.viewerDebug.partRenderStructure('test_sh4.ply').texelsPerSplat"), 18)

                # Switch SH degree via UI selector: SH4 -> SH1 -> SH0 and verify rendering pipeline changes cleanly
                sh_select = page.get_by_label("test_sh4.ply SH等级")
                self.assertEqual(sh_select.locator("option").count(), 5)
                sh_select.select_option("1")
                page.wait_for_timeout(200)
                self.assertEqual(page.evaluate("window.viewerDebug.partShDegree('test_sh4.ply')"), 1)
                self.assertEqual(page.evaluate("window.viewerDebug.partRenderStructure('test_sh4.ply').texelsPerSplat"), 3)
                self.assertIn("SH1", page.locator("#render-pipeline-info").inner_text())

                sh_select.select_option("0")
                page.wait_for_timeout(200)
                self.assertEqual(page.evaluate("window.viewerDebug.partShDegree('test_sh4.ply')"), 0)
                self.assertEqual(page.evaluate("window.viewerDebug.partRenderStructure('test_sh4.ply').texelsPerSplat"), 0)
                self.assertIn("SH0", page.locator("#render-pipeline-info").inner_text())

                sh_select.select_option("4")
                page.wait_for_timeout(250)
                non_bg = page.evaluate("""() => {
                    const c = document.querySelector('#viewport canvas');
                    const gl = c.getContext('webgl2');
                    const data = new Uint8Array(c.width * c.height * 4);
                    gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
                    let redHits = 0, greenHits = 0;
                    for (let i = 0; i < data.length; i += 4) {
                        if (data[i] > 160 && data[i + 1] < 100 && data[i + 2] < 100) redHits++;
                        if (data[i + 1] > 160 && data[i] < 100 && data[i + 2] < 100) greenHits++;
                    }
                    return { redHits, greenHits, err: gl.getError() };
                }""")
                self.assertEqual(non_bg["err"], 0)
                self.assertGreater(non_bg["redHits"], 50)
                self.assertGreater(non_bg["greenHits"], 50)
                self.assertFalse(errors, errors)
                browser.close()

    def test_individual_model_add_and_delete(self):
        errors = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(self.standalone.resolve().as_uri())
            page.set_input_files("#file-input", [str(FIXTURES / "cube_a.stl")])
            page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
            page.set_input_files("#file-input", [str(FIXTURES / "cube_b.stl")])
            page.wait_for_function("window.viewerDebug.partCount() === 2", timeout=20000)
            self.assertEqual(page.evaluate("window.viewerDebug.partNames()"), ["cube_a.stl", "cube_b.stl"])

            # Delete cube_a via per-row delete button
            page.get_by_role("button", name="删除 cube_a.stl").click()
            page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=10000)
            self.assertEqual(page.evaluate("window.viewerDebug.partNames()"), ["cube_b.stl"])

            # Append wedge.obj and test keyboard shortcuts (H toggle visibility, Delete remove, ? help toggle)
            page.set_input_files("#file-input", [str(FIXTURES / "wedge.obj")])
            page.wait_for_function("window.viewerDebug.partCount() === 2", timeout=20000)
            self.assertFalse(page.locator("#viewport-hint").is_hidden())
            page.keyboard.press("?")
            self.assertTrue(page.locator("#viewport-hint").is_hidden())
            page.keyboard.press("?")
            self.assertFalse(page.locator("#viewport-hint").is_hidden())
            page.keyboard.press("h")
            self.assertFalse(page.evaluate("window.viewerDebug.partVisible('wedge.obj')"))
            page.keyboard.press("h")
            self.assertTrue(page.evaluate("window.viewerDebug.partVisible('wedge.obj')"))
            page.locator("#delete-part").click()
            page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=10000)
            self.assertEqual(page.evaluate("window.viewerDebug.partNames()"), ["cube_b.stl"])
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
