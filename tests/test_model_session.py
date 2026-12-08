"""User-visible session reset and format capability regression checks."""
import base64
import struct
import tempfile
import threading
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

from tests.test_universal_viewer import ROOT, FIXTURES, write_test_splat


class ModelSessionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from build_standalone import build_standalone
        cls.temp = tempfile.TemporaryDirectory()
        cls.page_path = build_standalone(Path(cls.temp.name) / "index.html")
        build_standalone(ROOT / 'index.html')

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def setUp(self):
        self.pw = sync_playwright().start()
        self.browser = self.pw.chromium.launch(headless=True, args=[
            "--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"])
        self.page = self.browser.new_page(viewport={"width": 1380, "height": 880})
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.goto(self.page_path.as_uri())

    def tearDown(self):
        self.browser.close()
        self.pw.stop()
        self.assertEqual(self.errors, [])

    def load(self, files, count=1):
        self.page.set_input_files("#file-input", [str(f) for f in files])
        self.page.wait_for_function(
            "n => document.body.dataset.viewerReady === 'true' && "
            "document.getElementById('load-state').hidden && window.viewerDebug.partCount() === n",
            arg=count, timeout=25000)

    def test_replacing_model_resets_view_and_tools(self):
        p = self.page
        self.load([FIXTURES / "cube_a.stl", FIXTURES / "cube_b.stl"], 2)
        p.evaluate("window.viewerDebug.setProjection(true)")
        p.evaluate("window.viewerDebug.setMaterialMode('palette')")
        p.evaluate("window.viewerDebug.setClipActive(true)")
        p.evaluate("window.viewerDebug.setClipAxis('x', 30, 60)")
        p.locator("#explode-slider").fill("80")
        p.locator("#move-toggle").click()
        p.locator("#measure-toggle").click()
        p.evaluate("window.viewerDebug.addMeasurePoint(0,0,0)")
        p.evaluate("window.viewerDebug.addMeasurePoint(10,0,0)")
        p.evaluate("""() => {
            for (const [id, value] of [['display-mode','wireframe'],['bg-mode','#000000'],['env-intensity','180']]) {
                const el = document.getElementById(id); el.value = value;
                el.dispatchEvent(new Event(id === 'env-intensity' ? 'input' : 'change'));
            }
            document.getElementById('grid-toggle').click();
            document.getElementById('toggle-help').click();
        }""")
        self.load([FIXTURES / "cube_a.stl"])
        self.assertFalse(p.evaluate("window.viewerDebug.isOrtho()"))
        self.assertEqual(p.evaluate("window.viewerDebug.explode()"), 0)
        self.assertEqual(p.evaluate("window.viewerDebug.measurePointCount()"), 0)
        for id in ("move-toggle", "measure-toggle", "clip-toggle"):
            self.assertEqual(p.locator(f"#{id}").get_attribute("aria-pressed"), "false")
        for id, value in (("display-mode", "solid"), ("material-mode", "original"),
                          ("bg-mode", "gradient"), ("env-intensity", "100"),
                          ("clip-xmin", "0"), ("clip-xmax", "100")):
            self.assertEqual(p.locator(f"#{id}").input_value(), value)
        self.assertEqual(p.locator("#grid-toggle").get_attribute("aria-pressed"), "true")
        self.assertFalse(p.locator("#viewport-hint").is_hidden())
        self.assertTrue(p.locator("#undo-btn").is_disabled())

    def test_splats_hide_unsupported_actions_and_restore_for_mesh(self):
        p = self.page
        splat = Path(self.temp.name) / "sample.splat"
        write_test_splat(splat)
        self.load([splat])
        for id in ("display-mode", "material-mode", "env-intensity", "measure-toggle",
                   "export-glb", "export-stl", "export-xyz"):
            self.assertTrue(p.locator(f"#{id}").is_hidden(), id)
        p.keyboard.press("w")
        p.keyboard.press("d")
        self.assertEqual(p.locator("#measure-toggle").get_attribute("aria-pressed"), "false")
        p.get_by_text("导出", exact=True).click()
        self.assertTrue(p.locator("#export-ply").is_visible())
        self.load([FIXTURES / "cube_a.stl"])
        p.locator("summary").filter(has_text="显示").click()
        self.assertTrue(p.locator("#display-mode").is_visible())
        self.assertEqual(p.locator("#display-mode option").count(), 3)
        self.assertFalse(p.locator("#measure-toggle").is_hidden())
        p.locator("summary").filter(has_text="导出").click()
        self.assertTrue(p.locator("#export-glb").is_visible())
        self.assertTrue(p.locator("#export-ply").is_hidden())

    def test_sparse_points_without_faces_hide_wireframe(self):
        cloud = Path(self.temp.name) / "sparse.xyz"
        cloud.write_text("0 0 0\n1 0 0\n2 0 0\n", encoding="utf-8")
        self.load([cloud])
        self.assertTrue(self.page.locator("#export-stl").is_disabled())
        self.assertTrue(self.page.locator("#display-mode").is_hidden())
        self.assertTrue(self.page.locator("#export-stl").is_hidden())
        self.page.locator("summary").filter(has_text="导出").click()
        self.assertTrue(self.page.locator("#export-xyz").is_visible())

    def test_six_axis_robot_folder_preserves_geometry_and_resets_joints(self):
        self.page.evaluate('window.showSaveFilePicker = undefined')
        folder = ROOT / 'asset/urdf/fanuc_lrmate200id'
        self.page.set_input_files('#folder-input', str(folder))
        self.page.wait_for_function("document.getElementById('load-state').hidden && window.viewerDebug.urdfJointCount() === 6", timeout=30000)
        self.assertEqual(self.page.evaluate('window.viewerDebug.partCount()'), 1)
        self.assertEqual(self.page.locator('#urdf-joints-list input').count(), 6)
        self.assertTrue(self.page.locator('#urdf-section').is_visible())
        self.assertTrue(self.page.locator('#explode-slider').is_hidden())
        # Download actual transformed mesh data; joint motion must change real geometry.
        def export_scene():
            self.page.locator('summary').filter(has_text='导出').click()
            with self.page.expect_download() as download:
                self.page.locator('#export-glb').click()
            return Path(download.value.path()).read_bytes()
        original = export_scene()
        self.page.get_by_label('关节 joint_2', exact=True).fill('0.7')
        changed = export_scene()
        self.assertNotEqual(original, changed)
        self.assertGreater(len(original), 300000)
        self.load([FIXTURES / 'cube_a.stl'])
        self.assertTrue(self.page.locator('#urdf-section').is_hidden())
        self.page.set_input_files('#folder-input', str(folder))
        self.page.wait_for_function("document.getElementById('load-state').hidden && window.viewerDebug.urdfJointCount() === 6", timeout=30000)
        self.assertEqual(self.page.get_by_label('关节 joint_2', exact=True).input_value(), '0')

    def test_missing_robot_mesh_reports_the_actual_file(self):
        robot = ROOT / 'asset/urdf/fanuc_lrmate200id/fanuc_lrmate200id.urdf'
        self.page.set_input_files('#file-input', str(robot))
        self.page.wait_for_function("document.getElementById('load-state').textContent.includes('URDF 缺少')")
        self.assertIn('base_link.stl', self.page.locator('#load-state').inner_text())
        self.assertEqual(self.page.evaluate('window.viewerDebug.partCount()'), 0)

    def test_curated_textured_samples_load_with_their_companions(self):
        root = ROOT / 'asset'
        for folder in [root / 'obj/male02', root / 'gltf/BoxTextured']:
            self.page.set_input_files('#folder-input', str(folder))
            self.page.wait_for_function("document.getElementById('load-state').hidden && window.viewerDebug.partCount() >= 1", timeout=30000)
            self.assertNotIn('缺失', self.page.locator('#toast').inner_text())
        for file in [root / 'glb/Duck.glb', root / 'stl/Avocado.stl', root / 'ply/BunnyMesh.ply']:
            self.load([file])

    def test_large_scan_point_cloud_does_not_offer_mesh_actions(self):
        self.load([ROOT / 'asset/ply/EaglePointCloud.ply'])
        self.assertIn('未网格化', self.page.locator('#part-props').inner_text())
        self.assertTrue(self.page.locator('#display-mode').is_hidden())
        self.assertTrue(self.page.locator('#export-glb').is_disabled())
        self.page.keyboard.press('w')
        self.assertEqual(self.page.locator('#display-mode').input_value(), 'solid')

    def test_http_path_load_replaces_and_resets(self):
        from serve import make_server
        server = make_server(0, str(ROOT))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            self.page.goto(f'http://127.0.0.1:{server.server_address[1]}/')
            self.load([FIXTURES / 'cube_a.stl'])
            self.page.evaluate('window.viewerDebug.setProjection(true)')
            self.page.evaluate('window.viewerDebug.setClipActive(true)')
            self.page.evaluate('path => window.viewerDebug.loadPath(path)', str(FIXTURES / 'cube_b.stl'))
            self.assertEqual(self.page.evaluate('window.viewerDebug.partNames()'), ['cube_b.stl'])
            self.assertFalse(self.page.evaluate('window.viewerDebug.isOrtho()'))
            self.assertEqual(self.page.locator('#clip-toggle').get_attribute('aria-pressed'), 'false')
        finally:
            server.shutdown()
            server.server_close()

    def test_dropped_robot_directory_reads_all_subdirectories_and_batches(self):
        folder = ROOT / 'asset/urdf/fanuc_lrmate200id'
        payload = [{'path': str(f.relative_to(folder)), 'data': base64.b64encode(f.read_bytes()).decode()}
                   for f in sorted(folder.rglob('*')) if f.is_file()]
        self.page.evaluate("""payload => {
            const root = { name: 'fanuc_lrmate200id', isDirectory: true, children: new Map() };
            for (const item of payload) {
                const parts = item.path.split('/');
                let node = root;
                for (const name of parts.slice(0, -1)) {
                    if (!node.children.has(name)) node.children.set(name, { name, isDirectory: true, children: new Map() });
                    node = node.children.get(name);
                }
                const name = parts.at(-1);
                const bytes = Uint8Array.from(atob(item.data), c => c.charCodeAt(0));
                node.children.set(name, { name, isFile: true, file: resolve => queueMicrotask(() => resolve(new File([bytes], name))) });
            }
            function prepare(node, prefix = '') {
                node.fullPath = prefix + '/' + node.name;
                if (node.isDirectory) {
                    for (const child of node.children.values()) prepare(child, node.fullPath);
                    node.createReader = () => {
                        const remaining = [...node.children.values()];
                        return { readEntries: resolve => queueMicrotask(() => resolve(remaining.splice(0, 2))) };
                    };
                }
                return node;
            }
            const dt = new DataTransfer();
            dt.items.add(new File([], root.name));
            Object.defineProperty(dt, 'items', { value: [{ kind: 'file', webkitGetAsEntry: () => prepare(root) }] });
            window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        }""", payload)
        self.page.wait_for_function("document.body.dataset.viewerReady === 'true' || document.getElementById('load-state').textContent.includes('加载失败')", timeout=30000)
        self.assertEqual(self.page.evaluate('window.viewerDebug.urdfJointCount()'), 6,
                         self.page.locator('#load-state').inner_text())
        self.assertEqual(self.page.evaluate('window.viewerDebug.partCount()'), 1)
        self.assertTrue(self.page.locator('#urdf-section').is_visible())

    def test_real_sog_hides_display_options_even_with_display_menu_open(self):
        self.load([FIXTURES / 'cube_a.stl'])
        self.page.locator('summary').filter(has_text='显示').click()
        self.page.locator('#display-mode').select_option('wireframe')
        self.load([ROOT / 'asset/sog/skull.sog'])
        self.page.locator('summary').filter(has_text='显示').click()
        self.assertTrue(self.page.locator('#display-mode').is_hidden())
        self.assertTrue(self.page.locator('#display-mode').locator('..').evaluate('el => el.hidden'))
        self.assertTrue(self.page.locator('#material-mode').is_hidden())
        self.assertTrue(self.page.locator('#env-intensity').is_hidden())
        self.assertEqual(self.page.locator('#display-mode').input_value(), 'solid')
        self.assertEqual(self.page.evaluate("window.viewerDebug.partMaxShDegree('skull.sog')"), 3)
        self.assertEqual(self.page.get_by_label('skull.sog SH等级').locator('option').count(), 4)

    def test_splat_depth_occlusion_against_mesh_and_entrance_animations(self):
        p = self.page
        td = Path(self.temp.name)
        # Single bright red splat centered at (0, 0, 0)
        splat = td / 'red_center.splat'
        splat.write_bytes(struct.pack('<6f8B', 0.0, 0.0, 0.0, 0.8, 0.8, 0.8, 250, 15, 15, 250, 255, 128, 128, 128))
        # Large quad mesh at z = +2 (in front of splat from front view)
        wall = td / 'wall.obj'
        wall.write_text('v -4 -4 2\nv 4 -4 2\nv 4 4 2\nv -4 4 2\nf 1 2 3\nf 1 3 4\n', encoding='utf-8')
        # Verify initial load via file input actually starts entrance animation at morph < 0.5 and finishes at 1.0
        self.load([splat, wall], 2)
        m0 = p.evaluate('window.viewerDebug.splatAnimMorph()')
        self.assertLess(m0, 0.5)
        self.assertEqual(p.locator('#splat-anim-mode').input_value(), 'gather')
        p.locator('.tree-row .tree-name').filter(has_text='red_center.splat').click()
        self.assertEqual(p.locator('#part-props button:has-text("重播")').count(), 1)
        p.wait_for_function('window.viewerDebug.splatAnimMorph() === 1.0', timeout=12000)
        p.evaluate('window.viewerDebug.finishSplatAnimation()')
        p.keyboard.press('1')  # front view (+Z looking toward origin)
        p.wait_for_timeout(200)
        # Wall at z=+2 is in front of splat at z=0, so red splat must be occluded
        front_red = p.evaluate("""() => {
            const c = document.querySelector('#viewport canvas');
            const gl = c.getContext('webgl2');
            const d = new Uint8Array(c.width * c.height * 4);
            gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, d);
            let red = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i+1] < 80 && d[i+2] < 80) red++;
            return { red, err: gl.getError() };
        }""")
        self.assertEqual(front_red['err'], 0)
        self.assertEqual(front_red['red'], 0)

        # From back view (-Z looking toward origin), splat at z=0 is in front of wall at z=+2 -> visible!
        p.keyboard.press('2')
        p.wait_for_timeout(200)
        back_red = p.evaluate("""() => {
            const c = document.querySelector('#viewport canvas');
            const gl = c.getContext('webgl2');
            const d = new Uint8Array(c.width * c.height * 4);
            gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, d);
            let red = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i+1] < 80 && d[i+2] < 80) red++;
            return red;
        }""")
        self.assertGreater(back_red, 500)

        # Verify all 3 animation modes run cleanly and settle to morph=1.0, and hide when mesh-only loads
        for mode in ('wave', 'gather', 'stagger'):
            p.evaluate(f"window.viewerDebug.setSplatAnimMode('{mode}')")
            p.wait_for_timeout(150)
            p.wait_for_function('window.viewerDebug.splatAnimMorph() === 1.0', timeout=12000)

        self.load([FIXTURES / 'cube_a.stl'])
        p.locator('summary').filter(has_text='显示').click()
        self.assertTrue(p.locator('#splat-anim-mode').is_hidden())


if __name__ == "__main__":
    unittest.main()
