"""End-to-end checks for the standalone universal 3D viewer."""

import gzip
import json
import math
import struct
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import urllib.parse
import zipfile
import zlib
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


def make_rgba_png(width, height, pixels):
    """Create a minimal RGBA PNG from a list of (r, g, b, a) tuples."""
    raw_rows = bytearray()
    for y in range(height):
        raw_rows.append(0)  # filter type 0
        for x in range(width):
            r, g, b, a = pixels[y * width + x]
            raw_rows.extend((r & 255, g & 255, b & 255, a & 255))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw_rows))) + chunk(b"IEND", b"")


def write_test_splat(path):
    # Two splats at (-1,0,0) red and (1,0,0) green
    rows = []
    for px, rgb in ((-1.0, (240, 20, 20)), (1.0, (20, 240, 20))):
        rows.append(struct.pack("<6f8B", px, 0.0, 0.0, 0.2, 0.2, 0.2, rgb[0], rgb[1], rgb[2], 240, 255, 128, 128, 128))
    path.write_bytes(b"".join(rows))


def write_test_spz_v2(path):
    # SPZ v2 gzipped, count=2, shDegree=0, fractionalBits=12
    header = struct.pack("<3I4B", 0x5053474E, 2, 2, 0, 12, 0, 0)
    pos = bytearray()
    for px in (-1.5, 1.5):
        for v in (px, 0.0, 0.0):
            iv = int(round(v * (1 << 12))) & 0xFFFFFF
            pos.extend((iv & 0xFF, (iv >> 8) & 0xFF, (iv >> 16) & 0xFF))
    alphas = bytes([240, 240])
    colors = bytes([240, 20, 20, 20, 240, 20])
    scales = bytes([128, 128, 128, 128, 128, 128])
    rots = bytes([128, 128, 128, 128, 128, 128])
    path.write_bytes(gzip.compress(header + bytes(pos) + alphas + colors + scales + rots))


def write_test_ksplat(path):
    # Compression mode 0, 1 section, 2 splats
    main_hdr = bytearray(4096)
    struct.pack_into("<II", main_hdr, 4, 1, 0)  # maxSections=1
    struct.pack_into("<IHBB", main_hdr, 16, 2, 0, 0, 0)  # totalSplats=2, compMode=0, shDeg=0
    sec_hdr = bytearray(1024)
    splat_bytes = 44
    struct.pack_into("<I", sec_hdr, 0, 2)  # secCount=2
    struct.pack_into("<I", sec_hdr, 8, 256)
    struct.pack_into("<I", sec_hdr, 40, 0)  # bucketsMetaBytes=0
    struct.pack_into("<I", sec_hdr, 44, 2 * splat_bytes)
    body = bytearray()
    for px, rgb in ((-1.2, (25, 25, 240)), (1.2, (240, 240, 25))):
        body.extend(struct.pack("<10f4B", px, 0.0, 0.0, 0.25, 0.25, 0.25, 1.0, 0.0, 0.0, 0.0, rgb[0], rgb[1], rgb[2], 240))
    path.write_bytes(bytes(main_hdr) + bytes(sec_hdr) + bytes(body))


def write_test_sog(path):
    meta = {
        "count": 2,
        "means": {"mins": [-2.0, -1.0, -1.0], "maxs": [2.0, 1.0, 1.0], "files": ["means_l.png", "means_u.png"]},
        "quats": {"files": ["quats.png"]},
        "scales": {"mins": [-2.0, -2.0, -2.0], "maxs": [0.0, 0.0, 0.0], "files": ["scales.png"]},
        "sh0": {"files": ["sh0.png"]},
    }
    # Encode normalized positions (0.25 -> -1.0, 0.75 -> +1.0)
    u16_a = [int(0.25 * 65535), int(0.5 * 65535), int(0.5 * 65535)]
    u16_b = [int(0.75 * 65535), int(0.5 * 65535), int(0.5 * 65535)]
    means_l = make_rgba_png(2, 1, [(u16_a[0] & 255, u16_a[1] & 255, u16_a[2] & 255, 255),
                                    (u16_b[0] & 255, u16_b[1] & 255, u16_b[2] & 255, 255)])
    means_u = make_rgba_png(2, 1, [((u16_a[0] >> 8) & 255, (u16_a[1] >> 8) & 255, (u16_a[2] >> 8) & 255, 255),
                                    ((u16_b[0] >> 8) & 255, (u16_b[1] >> 8) & 255, (u16_b[2] >> 8) & 255, 255)])
    quats = make_rgba_png(2, 1, [(128, 128, 128, 252), (128, 128, 128, 252)])
    scales = make_rgba_png(2, 1, [(80, 80, 80, 255), (80, 80, 80, 255)])
    sh0 = make_rgba_png(2, 1, [(230, 30, 30, 240), (30, 230, 30, 240)])
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("meta.json", json.dumps(meta))
        zf.writestr("means_l.png", means_l)
        zf.writestr("means_u.png", means_u)
        zf.writestr("quats.png", quats)
        zf.writestr("scales.png", scales)
        zf.writestr("sh0.png", sh0)


def write_test_3mf(path):
    xml = """<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <basematerials id="1">
      <base name="Red" displaycolor="#E63946" />
      <base name="Teal" displaycolor="#0B8888" />
    </basematerials>
    <object id="2" type="model" name="colored_block" pid="1" pindex="1">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="10" y="10" z="0"/><vertex x="0" y="10" z="0"/>
          <vertex x="0" y="0" z="10"/><vertex x="10" y="0" z="10"/><vertex x="10" y="10" z="10"/><vertex x="0" y="10" z="10"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="1" v3="2" pid="1" p1="0"/><triangle v1="0" v2="2" v3="3" pid="1" p1="0"/>
          <triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
          <triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/>
          <triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
          <triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/>
          <triangle v1="3" v2="0" v3="4"/><triangle v1="3" v2="4" v3="7"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build>
</model>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("3D/3dmodel.model", xml)


def write_test_fbx_ascii(path):
    path.write_text("""
; FBX 7.4.0 project file
Objects:  {
    Geometry: 1001, "Geometry::TestTetra", "Mesh" {
        Vertices: *12 {
            a: 0,0,0, 10,0,0, 0,10,0, 0,0,10
        }
        PolygonVertexIndex: *12 {
            a: 0,1,-3, 0,2,-4, 0,3,-2, 1,2,-4
        }
    }
}
""", encoding="utf-8")


def write_test_urdf(path):
    path.write_text("""<?xml version="1.0"?>
<robot name="mini_arm">
  <link name="base_link">
    <visual><geometry><box size="0.2 0.2 0.1"/></geometry><material name="blue"><color rgba="0.1 0.4 0.8 1"/></material></visual>
  </link>
  <link name="arm_link">
    <visual><origin xyz="0 0 0.15"/><geometry><cylinder radius="0.03" length="0.3"/></geometry><material name="orange"><color rgba="0.9 0.5 0.1 1"/></material></visual>
  </link>
  <joint name="shoulder" type="revolute">
    <parent link="base_link"/><child link="arm_link"/>
    <origin xyz="0 0 0.05"/><axis xyz="0 1 0"/>
    <limit lower="-1.57" upper="1.57" effort="10" velocity="1"/>
  </joint>
</robot>""", encoding="utf-8")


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
            page.keyboard.press("f")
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
            self.assertGreater(distance(center_before, center_after), 0.5)
            page.locator('#part-props').get_by_role("button", name="复位偏移", exact=True).click()
            reset = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            self.assertLess(distance(reset, center_before), 1e-6)
            # Test reset-all updates explode output & distance too
            page.locator("#explode-slider").fill("80")
            page.locator('summary').filter(has_text='编辑').click()
            page.locator('#reset-all').click()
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

    def test_tree_and_part_properties(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.goto(self.standalone.resolve().as_uri())
            page.set_input_files("#file-input", [str(FIXTURES / 'cube_a.stl'), str(FIXTURES / 'cube_b.stl')])
            page.wait_for_function("window.viewerDebug.partCount() > 1", timeout=20000)
            self.assertEqual(
                page.locator(".tree-row").count(),
                page.evaluate("window.viewerDebug.partCount()"),
            )
            page.locator(".tree-row .tree-name").first.click()
            labels = page.evaluate(
                "[...document.querySelectorAll('#part-props .prop-label')].map(e => e.textContent)"
            )
            for label in ("名称", "可见", "透明度", "偏移 X"):
                self.assertIn(label, labels)
            self.assertEqual(page.locator(".tree-row.selected").count(), 1)
            page.locator("#explode-slider").fill("100")
            self.assertGreater(page.evaluate("window.viewerDebug.explodeDistanceMm()"), 0.0)
            browser.close()

    def test_drop_recovers_after_unsupported_format(self):
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.goto(self.standalone.resolve().as_uri())
            page.evaluate("""(() => {
              const dt = new DataTransfer();
              dt.items.add(new File(["bad"], "bad.xyz"));
              window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
            })()""")
            page.wait_for_function(
                "document.getElementById('load-state').textContent.includes('加载失败')",
                timeout=10000,
            )
            page.evaluate("""(() => {
              const obj = "v 0 0 0\\nv 10 0 0\\nv 0 10 0\\nf 1 2 3\\n";
              const dt = new DataTransfer();
              dt.items.add(new File([obj], "tri.obj"));
              window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
            })()""")
            page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
            self.assertTrue(page.evaluate("document.getElementById('load-state').hidden"))
            browser.close()

    def _scene_archive_removed(self):
        self.skipTest("场景存档功能已移除")
        glb = ROOT / "asset" / "v8_assembly_parts.glb"
        if not glb.is_file():
            self.skipTest("v8_assembly_parts.glb missing")
        with tempfile.TemporaryDirectory() as tmpdir:
            scene_path = Path(tmpdir) / "view.json"
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    headless=True,
                    args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
                )
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                page.goto(self.standalone.resolve().as_uri())
                page.set_input_files("#file-input", [str(glb)])
                page.wait_for_function("window.viewerDebug.partCount() > 1", timeout=20000)
                names = page.evaluate("window.viewerDebug.partNames()")
                scene = {
                    "format": "openpano-scene-v1",
                    "files": ["v8_assembly_parts.glb"],
                    "view": {"explode": 60, "background": "#000000", "env": 120},
                    "parts": [{"name": names[0], "visible": False, "opacity": 1, "offset": [0, 0, 0]}],
                }
                scene_path.write_text(json.dumps(scene), encoding="utf-8")
                page.set_input_files("#scene-input", [str(scene_path)])
                page.wait_for_function(
                    "document.getElementById('explode-slider').value === '60'",
                    timeout=10000,
                )
                self.assertEqual(page.evaluate("document.getElementById('bg-mode').value"), "#000000")
                self.assertFalse(page.evaluate("window.viewerDebug.partVisible(" + json.dumps(names[0]) + ")"))
                browser.close()
    def test_obj_texture_fallback_when_mtl_name_mismatch(self):
        def write_bmp(path, size=16):
            row = size * 3
            pad = (4 - row % 4) % 4
            data = bytearray()
            for _ in range(size):
                for _ in range(size):
                    data += bytes((30, 30, 220))
                data += b"\x00" * pad
            header = struct.pack("<2sIHHI", b"BM", 54 + len(data), 0, 0, 54)
            info = struct.pack("<IiiHHIIiiII", 40, size, size, 1, 24, 0, len(data), 2835, 2835, 0, 0)
            path.write_bytes(header + info + bytes(data))

        with tempfile.TemporaryDirectory() as tmpdir:
            td = Path(tmpdir)
            obj = td / "t.obj"
            mtl = td / "t.mtl"
            tex = td / "t_tex.bmp"
            obj.write_text(
                "mtllib t.mtl\nusemtl defaultMat\nv 0 0 0\nv 10 0 0\nv 0 10 0\n"
                "vt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n",
                encoding="utf-8",
            )
            mtl.write_text("newmtl defaultMat\nmap_Kd t.bmp\n", encoding="utf-8")
            write_bmp(tex)
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    headless=True,
                    args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
                )
                page = browser.new_page(viewport={"width": 900, "height": 700})
                page.goto(self.standalone.resolve().as_uri())
                page.set_input_files("#file-input", [str(obj), str(mtl), str(tex)])
                page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
                page.wait_for_function(
                    "document.getElementById('toast').textContent.includes('已改用')",
                    timeout=10000,
                )
                page.wait_for_function("document.body.dataset.viewerReady === 'true' && document.getElementById('load-state').hidden")
                page.keyboard.press('f')
                page.wait_for_timeout(200)
                stats = page.evaluate("""(() => {
                  const c = document.querySelector('#viewport canvas');
                  const gl = c.getContext('webgl2') || c.getContext('webgl');
                  const data = new Uint8Array(c.width * c.height * 4);
                  gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
                  let reddish = 0;
                  for (let i = 0; i < data.length; i += 4) {
                    if (data[i] > 150 && data[i + 1] < 90 && data[i + 2] < 90) reddish++;
                  }
                  return reddish;
                })()""")
                self.assertGreater(stats, 100)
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
            for px, fdc, ch_off in ((-1.5, (1.0, -1.5, -1.5), 0), (1.5, (-1.5, 1.0, -1.5), 24)):
                rest = [0.0] * 72
                rest[ch_off + 0] = -0.6
                rest[ch_off + 19] = -2.0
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
                self.assertEqual(page.evaluate("window.viewerDebug.partRenderStructure('test_sh4.ply').texelsPerSplat"), 9)

                # Switch SH degree via UI selector: SH4 -> SH1 -> SH0 and verify rendering pipeline changes cleanly
                page.wait_for_function("document.getElementById('load-state').hidden")
                sh_select = page.get_by_label("test_sh4.ply SH等级")
                self.assertEqual(sh_select.locator("option").count(), 5)
                sh_select.select_option("1")
                page.wait_for_timeout(200)
                self.assertEqual(page.evaluate("window.viewerDebug.partShDegree('test_sh4.ply')"), 1)
                self.assertEqual(page.evaluate("window.viewerDebug.partRenderStructure('test_sh4.ply').texelsPerSplat"), 2)
                self.assertIn("SH1", page.locator("#part-props").inner_text())

                sh_select.select_option("0")
                page.wait_for_timeout(200)
                self.assertEqual(page.evaluate("window.viewerDebug.partShDegree('test_sh4.ply')"), 0)
                self.assertEqual(page.evaluate("window.viewerDebug.partRenderStructure('test_sh4.ply').texelsPerSplat"), 0)
                self.assertIn("SH0", page.locator("#part-props").inner_text())
                page.evaluate("""() => {
                    const c = document.querySelector('#viewport canvas');
                    const gl = c.getContext('webgl2');
                    const d = new Uint8Array(c.width * c.height * 4);
                    gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, d);
                    window.__sh0Pixels = d;
                }""")

                sh_select.select_option("4")
                page.wait_for_timeout(250)
                non_bg = page.evaluate("""() => {
                    const c = document.querySelector('#viewport canvas');
                    const gl = c.getContext('webgl2');
                    const data = new Uint8Array(c.width * c.height * 4);
                    gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
                    let redHits = 0, greenHits = 0, maxShDiff = 0;
                    const sh0 = window.__sh0Pixels;
                    for (let i = 0; i < data.length; i += 4) {
                        if (data[i] > 160 && data[i + 1] < 100 && data[i + 2] < 100) redHits++;
                        if (data[i + 1] > 160 && data[i] < 100 && data[i + 2] < 100) greenHits++;
                        for (let k = 0; k < 3; k++) maxShDiff = Math.max(maxShDiff, Math.abs(data[i + k] - sh0[i + k]));
                    }
                    return { redHits, greenHits, maxShDiff, err: gl.getError() };
                }""")
                self.assertEqual(non_bg["err"], 0)
                self.assertGreater(non_bg["redHits"], 50)
                self.assertGreater(non_bg["greenHits"], 50)
                self.assertGreater(non_bg["maxShDiff"], 30)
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
            page.wait_for_function("window.viewerDebug.partNames()[0] === 'cube_b.stl' && document.getElementById('load-state').hidden", timeout=20000)
            self.assertEqual(page.evaluate("window.viewerDebug.partNames()"), ["cube_b.stl"])

            # Append wedge.obj and test keyboard shortcuts (H toggle visibility, Delete remove, ? help toggle)
            page.set_input_files("#file-input", [str(FIXTURES / "wedge.obj")])
            page.wait_for_function("window.viewerDebug.partNames()[0] === 'wedge.obj' && document.getElementById('load-state').hidden", timeout=20000)
            self.assertFalse(page.locator("#viewport-hint").is_hidden())
            page.keyboard.press("?")
            self.assertTrue(page.locator("#viewport-hint").is_hidden())
            page.keyboard.press("?")
            self.assertFalse(page.locator("#viewport-hint").is_hidden())
            page.keyboard.press("h")
            self.assertFalse(page.evaluate("window.viewerDebug.partVisible('wedge.obj')"))
            page.keyboard.press("h")
            self.assertTrue(page.evaluate("window.viewerDebug.partVisible('wedge.obj')"))
            page.keyboard.press('Delete')
            page.wait_for_function("window.viewerDebug.partCount() === 0", timeout=10000)
            self.assertEqual(page.evaluate("window.viewerDebug.partNames()"), [])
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

    def test_compressed_3dgs_formats_and_global_compositor(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            td = Path(tmpdir)
            splat_p = td / "a.splat"
            spz_p = td / "b.spz"
            ksplat_p = td / "c.ksplat"
            sog_p = td / "d.sog"
            write_test_splat(splat_p)
            write_test_spz_v2(spz_p)
            write_test_ksplat(ksplat_p)
            write_test_sog(sog_p)

            errors = []
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    headless=True,
                    args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
                )
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(self.standalone.resolve().as_uri())

                # Load all 4 compressed 3DGS formats together into GlobalSplatCompositor
                page.set_input_files("#file-input", [str(splat_p), str(spz_p), str(ksplat_p), str(sog_p)])
                page.wait_for_function("window.viewerDebug.partCount() === 4", timeout=20000)
                for fn in ("a.splat", "b.spz", "c.ksplat", "d.sog"):
                    self.assertTrue(page.evaluate(f"window.viewerDebug.isGaussianPart({json.dumps(fn)})"))

                # Toggle Orthographic projection on 3DGS
                page.keyboard.press("p")
                self.assertTrue(page.evaluate("window.viewerDebug.isOrtho()"))
                page.wait_for_timeout(150)

                # Verify WebGL2 draws non-background pixels cleanly without GL error
                gl_check = page.evaluate("""() => {
                    const c = document.querySelector('#viewport canvas');
                    const gl = c.getContext('webgl2');
                    const data = new Uint8Array(c.width * c.height * 4);
                    gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
                    let nonBg = 0;
                    for (let i = 0; i < data.length; i += 4) {
                        if (Math.abs(data[i] - 238) > 15 || Math.abs(data[i+1] - 242) > 15 || Math.abs(data[i+2] - 243) > 15) nonBg++;
                    }
                    return { nonBg, err: gl.getError() };
                }""")
                self.assertEqual(gl_check["err"], 0)
                self.assertGreater(gl_check["nonBg"], 50)

                # Export Gaussian PLY header starts with "ply\n"
                ply_head = bytes(page.evaluate("window.viewerDebug.exportPlyBytes('a.splat')"))
                self.assertTrue(ply_head.startswith(b"ply\n"))

                # Large .sog (>50k splats) with WebP textures + rotation settle check: must render full count
                large_count = 50000
                large_sog = td / "large.sog"
                large_meta = {
                    "version": 2,
                    "count": large_count,
                    "means": {"mins": [-1.0, -1.0, -1.0], "maxs": [1.0, 1.0, 1.0], "files": ["means_l.png", "means_u.png"]},
                    "quats": {"files": ["quats.png"]},
                    "scales": {"mins": [-3.0, -3.0, -3.0], "maxs": [-2.0, -2.0, -2.0], "files": ["scales.png"]},
                    "sh0": {"files": ["sh0.png"]},
                }
                w, h = 250, 200
                px_ml = [(0, 128, 128, 255)] * (w * h)
                px_mu = [(int((i / large_count) * 255), 128, 128, 255) for i in range(w * h)]
                px_q = [(128, 128, 128, 252)] * (w * h)
                px_s = [(128, 128, 128, 255)] * (w * h)
                px_c = [(200, 100, 50, 220)] * (w * h)
                with zipfile.ZipFile(large_sog, "w") as zf:
                    zf.writestr("meta.json", json.dumps(large_meta))
                    zf.writestr("means_l.png", make_rgba_png(w, h, px_ml))
                    zf.writestr("means_u.png", make_rgba_png(w, h, px_mu))
                    zf.writestr("quats.png", make_rgba_png(w, h, px_q))
                    zf.writestr("scales.png", make_rgba_png(w, h, px_s))
                    zf.writestr("sh0.png", make_rgba_png(w, h, px_c))

                page.evaluate("window.viewerDebug.clearAll()")
                page.wait_for_function("window.viewerDebug.partCount() === 0", timeout=10000)
                page.set_input_files("#file-input", [str(large_sog)])
                page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
                page.wait_for_timeout(200)
                self.assertEqual(page.evaluate("window.viewerDebug.splatInstanceCount()"), large_count)
                # Rotate camera via mouse drag and wait for settle
                page.mouse.move(640, 400)
                page.mouse.down()
                page.mouse.move(840, 320, steps=12)
                page.mouse.up()
                page.wait_for_timeout(500)
                self.assertEqual(page.evaluate("window.viewerDebug.splatInstanceCount()"), large_count)

                self.assertFalse(errors, errors)
                browser.close()

    def test_cad_engineering_formats_and_urdf(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            td = Path(tmpdir)
            tex_p = td / "tex.png"
            tex_p.write_bytes(make_rgba_png(2, 2, [(200, 40, 40, 255)] * 4))
            mtl_p = td / "mat.mtl"
            mtl_p.write_text("newmtl RedMat\nKd 0.9 0.1 0.1\nmap_Kd tex.png\n", encoding="utf-8")
            obj_p = td / "textured.obj"
            obj_p.write_text(
                "mtllib mat.mtl\nusemtl RedMat\n"
                "v 0 0 0\nv 5 0 0\nv 0 5 0\n"
                "vt 0 0\nvt 1 0\nvt 0 1\n"
                "f 1/1 2/2 3/3\n",
                encoding="utf-8",
            )
            mf_p = td / "block.3mf"
            write_test_3mf(mf_p)
            fbx_p = td / "tetra.fbx"
            write_test_fbx_ascii(fbx_p)
            urdf_p = td / "arm.urdf"
            write_test_urdf(urdf_p)

            step_p = ROOT / "asset" / "step" / "as1_pe_203.stp"
            igs_p = ROOT / "asset" / "iges" / "surf114.igs"
            brep_p = ROOT / "asset" / "brep" / "Motor-c.brep"

            errors = []
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(
                    headless=True,
                    args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
                )
                page = browser.new_page(viewport={"width": 1280, "height": 800})
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.goto(self.standalone.resolve().as_uri())

                # OBJ + MTL + PNG companion
                page.set_input_files("#file-input", [str(obj_p), str(mtl_p), str(tex_p)])
                page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)

                # 3MF + FBX + URDF
                page.set_input_files("#file-input", [str(mf_p), str(fbx_p), str(urdf_p)])
                page.wait_for_function("window.viewerDebug.partCount() === 3 && document.getElementById('load-state').hidden", timeout=20000)
                self.assertEqual(page.evaluate("window.viewerDebug.urdfJointCount()"), 1)
                self.assertFalse(page.locator("#urdf-section").is_hidden())
                self.assertTrue(page.evaluate("window.viewerDebug.setUrdfJointValue(0, 0.75)"))

                # Export GLB and verify magic header "glTF"
                glb_head = bytes(page.evaluate("window.viewerDebug.exportGlbBytes()"))
                self.assertTrue(glb_head.startswith(b"glTF"))

                # OCCT WASM STEP / IGES / BREP if testfiles exist
                cad_files = [str(p) for p in (step_p, igs_p, brep_p) if p.is_file()]
                if cad_files:
                    page.evaluate("window.viewerDebug.clearAll()")
                    page.wait_for_function("window.viewerDebug.partCount() === 0", timeout=10000)
                    page.set_input_files("#file-input", cad_files)
                    page.wait_for_function("document.body.dataset.viewerReady === 'true' && document.getElementById('load-state').hidden && window.viewerDebug.partCount() >= 3", timeout=40000)
                    self.assertGreaterEqual(page.evaluate("window.viewerDebug.partCount()"), len(cad_files))

                self.assertFalse(errors, errors)
                browser.close()

    def test_engineering_tools_views_clipping_measure_undo(self):
        errors = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(self.standalone.resolve().as_uri())
            page.set_input_files("#file-input", [str(FIXTURES / "cube_a.stl"), str(FIXTURES / "cube_b.stl")])
            page.wait_for_function("window.viewerDebug.partCount() === 2", timeout=20000)

            # Standard views + Ortho + Wireframe + Grid + Axis Gizmo
            for key in ("1", "2", "3", "4", "5", "0"):
                page.keyboard.press(key)
            page.keyboard.press("p")
            self.assertTrue(page.evaluate("window.viewerDebug.isOrtho()"))
            page.keyboard.press("p")
            self.assertFalse(page.evaluate("window.viewerDebug.isOrtho()"))
            page.keyboard.press("w")
            page.keyboard.press("g")
            page.wait_for_timeout(100)
            gizmo_non_empty = page.evaluate("""() => {
                const c = document.getElementById('axis-gizmo');
                const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                let hits = 0;
                for (let i = 3; i < d.length; i += 4) if (d[i] > 0) hits++;
                return hits;
            }""")
            self.assertGreater(gizmo_non_empty, 100)

            # Material mode toggle
            page.evaluate("window.viewerDebug.setMaterialMode('palette')")
            page.evaluate("window.viewerDebug.setMaterialMode('original')")

            # Section clipping
            page.evaluate("window.viewerDebug.setClipActive(true)")
            page.evaluate("window.viewerDebug.setClipAxis('x', 20, 80)")
            page.evaluate("window.viewerDebug.setClipActive(false)")

            # Measurement (2-point distance and 3-point 90 deg angle)
            page.evaluate("window.viewerDebug.addMeasurePoint(0, 0, 0)")
            page.evaluate("window.viewerDebug.addMeasurePoint(10, 0, 0)")
            self.assertIn("10.00 mm", page.evaluate("window.viewerDebug.measureText()"))
            page.evaluate("window.viewerDebug.addMeasurePoint(10, 10, 0)")
            self.assertIn("90.0°", page.evaluate("window.viewerDebug.measureText()"))

            # Undo / Redo via keyboard
            c_before = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            page.get_by_role("button", name="cube_b.stl", exact=True).click()
            page.get_by_label("X 偏移 (mm)", exact=True).fill("15")
            page.get_by_label("X 偏移 (mm)", exact=True).dispatch_event("change")
            c_moved = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            self.assertGreater(distance(c_before, c_moved), 10.0)
            page.evaluate("window.viewerDebug.undo()")
            c_undone = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            self.assertLess(distance(c_before, c_undone), 1e-4)
            page.evaluate("window.viewerDebug.redo()")
            c_redone = page.evaluate("window.viewerDebug.partCenter('cube_b.stl')")
            self.assertLess(distance(c_moved, c_redone), 1e-4)

            self.assertFalse(errors, errors)
            browser.close()

    def test_tauri_ipc_desktop_path_and_launch_files(self):
        errors = []
        stl_bytes = list((FIXTURES / "cube_a.stl").read_bytes())
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                headless=True,
                args=["--enable-webgl", "--use-gl=angle", "--use-angle=swiftshader"],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.add_init_script(f"""(() => {{
                const bytes = new Uint8Array({json.dumps(stl_bytes)});
                window.__TAURI__ = {{
                    core: {{
                        invoke: async (cmd, args) => {{
                            if (cmd === 'get_launch_files') return ['C:\\\\models\\\\launch_cube.stl'];
                            if (cmd === 'read_local_file' && args?.path?.endsWith('launch_cube.stl')) {{
                                return bytes.buffer.slice(0);
                            }}
                            throw new Error('not found: ' + args?.path);
                        }}
                    }}
                }};
            }})();""")
            page.goto(self.standalone.resolve().as_uri())
            page.wait_for_function("window.viewerDebug.partCount() === 1", timeout=20000)
            self.assertEqual(page.evaluate("window.viewerDebug.partNames()"), ["launch_cube.stl"])
            self.assertTrue(page.locator("#empty-dropzone").is_hidden())
            self.assertFalse(errors, errors)
            browser.close()


if __name__ == "__main__":
    unittest.main()
