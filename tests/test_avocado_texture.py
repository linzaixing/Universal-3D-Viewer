"""Texture coordinates must preserve the appearance of the source glTF asset."""
import json
import struct
import threading
import unittest

from playwright.sync_api import sync_playwright
from serve import make_server
from tests.test_universal_viewer import ROOT
from tools.fetch_sample_models import accessor


class AvocadoTextureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (ROOT / 'asset/glb/Avocado.glb').is_file() or not (ROOT / 'asset/obj/Avocado/Avocado.obj').is_file():
            raise unittest.SkipTest('当前精简资源库未保留 Avocado GLB/OBJ 对照样张')

    def test_obj_uv_origin_matches_original_gltf(self):
        data = (ROOT / 'asset/glb/Avocado.glb').read_bytes()
        json_length = struct.unpack_from('<I', data, 12)[0]
        doc = json.loads(data[20:20 + json_length])
        binary = data[28 + json_length:]
        primitive = doc['meshes'][0]['primitives'][0]
        original_uv = accessor(doc, binary, primitive['attributes']['TEXCOORD_0'])
        obj = (ROOT / 'asset/obj/Avocado/Avocado.obj').read_text()
        obj_uv = [list(map(float, line.split()[1:])) for line in obj.splitlines() if line.startswith('vt ')]
        self.assertEqual(len(original_uv), len(obj_uv))
        for (u, v), (obj_u, obj_v) in zip(original_uv, obj_uv):
            self.assertAlmostEqual(obj_u, u, places=6)
            # glTF uses image-top origin; Wavefront OBJ convention uses image-bottom.
            self.assertAlmostEqual(obj_v, 1 - v, places=6)

    def test_obj_base_colour_image_is_the_original_image(self):
        data = (ROOT / 'asset/glb/Avocado.glb').read_bytes()
        json_length = struct.unpack_from('<I', data, 12)[0]
        doc = json.loads(data[20:20 + json_length])
        binary = data[28 + json_length:]
        primitive = doc['meshes'][0]['primitives'][0]
        material = doc['materials'][primitive['material']]
        texture = doc['textures'][material['pbrMetallicRoughness']['baseColorTexture']['index']]
        image = doc['images'][texture['source']]
        view = doc['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        self.assertEqual((ROOT / 'asset/obj/Avocado/baseColor.png').read_bytes(),
                         binary[start:start + view['byteLength']])

    def test_obj_texture_renders_like_source_glb(self):
        server = make_server(0, str(ROOT))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(headless=True, args=[
                    '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader'])
                page = browser.new_page()
                page.goto(f'http://127.0.0.1:{server.server_address[1]}/')
                result = page.evaluate("""async () => {
                    const map = document.createElement('script');
                    map.type = 'importmap';
                    map.textContent = JSON.stringify({imports: {three: location.origin + '/vendor/three.module.js'}});
                    document.head.appendChild(map);
                    const THREE = await import('/vendor/three.module.js');
                    const { GLTFLoader } = await import('/vendor/loaders/GLTFLoader.js');
                    const { parseObjWithMtl } = await import('/src/formats_cad.js');
                    const read = async path => (await fetch(path)).arrayBuffer();
                    const gltf = await new GLTFLoader().parseAsync(await read('/asset/glb/Avocado.glb'), '');
                    const obj = await parseObjWithMtl(await read('/asset/obj/Avocado/Avocado.obj'),
                        ref => read('/asset/obj/Avocado/' + ref));
                    // Compare texture sampling itself, independent of the different PBR material parameters.
                    for (const group of [gltf.scene, obj]) group.traverse(node => {
                        if (node.isMesh) node.material = new THREE.MeshBasicMaterial({
                            map: node.material.map, side: THREE.DoubleSide, toneMapped: false});
                    });
                    const renderer = new THREE.WebGLRenderer({preserveDrawingBuffer: true, antialias: false});
                    renderer.setSize(256, 256);
                    renderer.outputColorSpace = THREE.SRGBColorSpace;
                    const box = new THREE.Box3().setFromObject(gltf.scene);
                    const center = box.getCenter(new THREE.Vector3());
                    const size = box.getSize(new THREE.Vector3()).length();
                    const camera = new THREE.OrthographicCamera(-size*.6, size*.6, size*.6, -size*.6, size*.01, size*20);
                    camera.position.copy(center).add(new THREE.Vector3(1, .6, 1).normalize().multiplyScalar(size*3));
                    camera.lookAt(center);
                    const gl = renderer.getContext();
                    const capture = group => {
                        const scene = new THREE.Scene(); scene.background = new THREE.Color(0);
                        scene.add(group); renderer.render(scene, camera);
                        const pixels = new Uint8Array(256*256*4);
                        gl.readPixels(0,0,256,256,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
                        return pixels;
                    };
                    const a = capture(gltf.scene), b = capture(obj);
                    let error = 0, foreground = 0;
                    for (let i = 0; i < a.length; i += 4) {
                        if (a[i] + a[i+1] + a[i+2] > 30) foreground++;
                        for (let c = 0; c < 3; c++) error += Math.abs(a[i+c] - b[i+c]);
                    }
                    const glError = gl.getError();
                    renderer.dispose();
                    return {foreground, meanError: error/(256*256*3), glError};
                }""")
                self.assertEqual(result['glError'], 0)
                self.assertGreater(result['foreground'], 1000)
                self.assertLess(result['meanError'], 2, result)
                browser.close()
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
