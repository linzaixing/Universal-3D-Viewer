"""Download curated public samples with attribution and build a standalone six-axis URDF.

Uses only the Python standard library. Existing samples are retained.
"""
import argparse
import copy
import hashlib
import json
import math
import re
import struct
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'asset'
RECORDS = []
KHRONOS = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models'
FANUC = 'https://raw.githubusercontent.com/ros-industrial/fanuc/noetic'


def save(path, data, source, note='Original upstream asset'):
    path = DEST / path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    RECORDS.append({'file': str(path.relative_to(ROOT)), 'source': source,
                    'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data), 'note': note})
    return path


def fetch(url):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={
                    'User-Agent': 'Universal-3D-Viewer-sample-collector'}), timeout=60) as res:
                data = res.read()
            if data[:50].lstrip().lower().startswith(b'<!doctype html'):
                raise ValueError('Received an HTML page instead of a model')
            return data
        except Exception:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def download(path, url):
    return save(path, fetch(url), url)


def robot():
    ns = '{http://wiki.ros.org/xacro}'
    macro_path = 'fanuc_lrmate200id_support/urdf/lrmate200id_macro.xacro'
    text = fetch(f'{FANUC}/{macro_path}').decode()
    save('urdf/fanuc_lrmate200id/upstream/lrmate200id_macro.xacro', text.encode(), f'{FANUC}/{macro_path}')
    # Expand only the documented expressions used by this particular upstream macro.
    text = text.replace('${prefix}', '')
    text = re.sub(r'\$\{radians\((-?\d+(?:\.\d+)?)\)\}',
                  lambda m: str(math.radians(float(m[1]))), text)
    text = text.replace('${pi}', str(math.pi)).replace('${-pi/2.0}', str(-math.pi / 2))
    if '${' in text:
        raise ValueError('Unexpected upstream Xacro expression; review before expanding')
    doc = ET.fromstring(text)
    macro = doc.find(f'{ns}macro')
    out = ET.Element('robot', name='fanuc_lrmate200id')
    colours_xml = fetch(f'{FANUC}/fanuc_resources/urdf/common_colours.xacro')
    save('urdf/fanuc_lrmate200id/upstream/common_colours.xacro', colours_xml,
         f'{FANUC}/fanuc_resources/urdf/common_colours.xacro')
    colours = {el.get('name'): el.get('value') for el in ET.fromstring(colours_xml)
               if el.tag == f'{ns}property'}
    colours = {name: re.sub(r'\$\{\s*(-?\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)\s*\}',
                           lambda m: str(float(m[1]) / float(m[2])), value)
               for name, value in colours.items()}
    mesh_refs = set()
    for original in macro:
        el = copy.deepcopy(original)
        for parent in el.iter():
            for child in list(parent):
                if child.tag.startswith(ns) and child.tag[len(ns):].startswith('material_'):
                    key = child.tag[len(ns):].replace('material_', 'color_')
                    material = ET.Element('material', name=key)
                    ET.SubElement(material, 'color', rgba=colours[key])
                    parent.remove(child)
                    parent.append(material)
        for mesh in el.iter('mesh'):
            ref = mesh.get('filename').replace('package://', '')
            mesh_refs.add(ref)
            mesh.set('filename', ref.replace('fanuc_lrmate200id_support/', ''))
        out.append(el)
    for ref in sorted(mesh_refs):
        download(f'urdf/fanuc_lrmate200id/{ref.split("/", 1)[1]}', f'{FANUC}/{ref}')
    ET.indent(out)
    save('urdf/fanuc_lrmate200id/fanuc_lrmate200id.urdf', ET.tostring(out, encoding='utf-8', xml_declaration=True),
         f'{FANUC}/{macro_path}', 'Expanded prefix, radian constants and named materials; original link geometry and kinematics retained')
    download('urdf/fanuc_lrmate200id/LICENSE', f'{FANUC}/LICENSE')
    joints = [j for j in out.findall('joint') if j.get('type') == 'revolute']
    assert len(joints) == 6
    print(f'FANUC: {len(joints)} revolute joints, {len(mesh_refs)} original meshes', flush=True)


def accessor(doc, binary, index):
    a = doc['accessors'][index]
    v = doc['bufferViews'][a['bufferView']]
    width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    fmt = {5121: 'B', 5123: 'H', 5125: 'I', 5126: 'f'}[a['componentType']]
    stride = v.get('byteStride', struct.calcsize(fmt) * width)
    start = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    return [struct.unpack_from('<' + fmt * width, binary, start + i * stride) for i in range(a['count'])]


def convert_avocado(glb_path):
    data = glb_path.read_bytes()
    json_len = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + json_len])
    binary = data[28 + json_len:]
    primitive = doc['meshes'][0]['primitives'][0]
    pos = accessor(doc, binary, primitive['attributes']['POSITION'])
    normals = accessor(doc, binary, primitive['attributes']['NORMAL'])
    uv = accessor(doc, binary, primitive['attributes']['TEXCOORD_0'])
    indices = [v[0] for v in accessor(doc, binary, primitive['indices'])]
    # This source has one mesh node. Mesh-only formats must bake its placement into geometry.
    node = next(node for node in doc['nodes'] if node.get('mesh') == 0)
    qx, qy, qz, qw = node.get('rotation', [0, 0, 0, 1])
    sx, sy, sz = node.get('scale', [1, 1, 1])
    tx, ty, tz = node.get('translation', [0, 0, 0])

    def rotate(v):
        x, y, z = v
        ux = 2 * (qy*z - qz*y)
        uy = 2 * (qz*x - qx*z)
        uz = 2 * (qx*y - qy*x)
        return (x + qw*ux + qy*uz - qz*uy,
                y + qw*uy + qz*ux - qx*uz,
                z + qw*uz + qx*uy - qy*ux)

    pos = [tuple(a+b for a, b in zip(rotate((x*sx, y*sy, z*sz)), (tx, ty, tz))) for x, y, z in pos]
    normals = [rotate((x/sx, y/sy, z/sz)) for x, y, z in normals]
    source = f'{KHRONOS}/Avocado/glTF-Binary/Avocado.glb'
    # Use the original base-colour texture and UVs; OBJ is a format conversion, not a new model.
    texture_index = doc['materials'][primitive['material']]['pbrMetallicRoughness']['baseColorTexture']['index']
    image = doc['images'][doc['textures'][texture_index]['source']]
    bv = doc['bufferViews'][image['bufferView']]
    texture = binary[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']]
    suffix = 'png' if image['mimeType'] == 'image/png' else 'jpg'
    save(f'obj/Avocado/baseColor.{suffix}', texture, source, 'Original embedded base-colour texture extracted unchanged')
    obj = ['# Microsoft Avocado, CC0; converted from Khronos GLB', 'mtllib Avocado.mtl', 'o Avocado', 'usemtl avocado']
    obj += ['v ' + ' '.join(map(str, p)) for p in pos]
    # glTF's texture origin is the image top, while Wavefront OBJ's V origin is the bottom.
    obj += [f'vt {u} {1.0 - v}' for u, v in uv]
    obj += ['vn ' + ' '.join(map(str, n)) for n in normals]
    for i in range(0, len(indices), 3):
        obj.append('f ' + ' '.join(f'{v+1}/{v+1}/{v+1}' for v in indices[i:i+3]))
    save('obj/Avocado/Avocado.obj', ('\n'.join(obj) + '\n').encode(), source,
         'GLB to OBJ with V=1-v origin conversion and source node placement baked; original base-colour texture')
    save('obj/Avocado/Avocado.mtl', f'newmtl avocado\nKd 1 1 1\nmap_Kd baseColor.{suffix}\n'.encode(), source, 'Base-colour material conversion; PBR channels remain in the original GLB')
    stl = bytearray(b'Microsoft Avocado CC0 / Khronos'.ljust(80, b'\0') + struct.pack('<I', len(indices) // 3))
    for i in range(0, len(indices), 3):
        points = [pos[v] for v in indices[i:i+3]]
        u = [points[1][k] - points[0][k] for k in range(3)]
        v = [points[2][k] - points[0][k] for k in range(3)]
        n = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]]
        length = math.sqrt(sum(x*x for x in n)) or 1
        stl += struct.pack('<12fH', *(x/length for x in n), *(x for p in points for x in p), 0)
    save('stl/Avocado.stl', stl, source, 'Binary STL conversion with source node placement baked; colour is unavailable in STL')
    ply = ['ply', 'format ascii 1.0', 'comment Microsoft Avocado CC0 / Khronos', f'element vertex {len(pos)}',
           'property float x', 'property float y', 'property float z', f'element face {len(indices)//3}',
           'property list uchar int vertex_indices', 'end_header']
    ply += [' '.join(map(str, p)) for p in pos]
    ply += ['3 ' + ' '.join(map(str, indices[i:i+3])) for i in range(0, len(indices), 3)]
    save('ply/Avocado.ply', ('\n'.join(ply) + '\n').encode(), source, 'Mesh PLY conversion with source node placement baked; original topology retained')
    print(f'Avocado conversions: {len(pos)} vertices / {len(indices)//3} triangles', flush=True)


def repair_avocado():
    """Regenerate local derived samples and migrate manifest paths without downloading again."""
    manifest = DEST / 'sources.json'
    records = json.loads(manifest.read_text()) if manifest.is_file() else []
    for record in records:
        if record['file'].startswith('models/'):
            record['file'] = 'asset/' + record['file'][len('models/'):]
        record['file'] = record['file'].replace('asset/high_quality/', 'asset/', 1)
    convert_avocado(DEST / 'glb/Avocado.glb')
    updates = {record['file']: record for record in RECORDS}
    existing = {record['file'] for record in records}
    records = [updates.get(record['file'], record) for record in records]
    records += [record for name, record in updates.items() if name not in existing]
    manifest.write_text(json.dumps(records, indent=2, ensure_ascii=False))


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    robot()
    avocado = download('glb/Avocado.glb', f'{KHRONOS}/Avocado/glTF-Binary/Avocado.glb')
    download('glb/Avocado-LICENSE.md', f'{KHRONOS}/Avocado/README.md')
    convert_avocado(avocado)
    download('glb/BoomBox.glb', f'{KHRONOS}/BoomBox/glTF-Binary/BoomBox.glb')
    gltf = download('gltf/BoomBox/BoomBox.gltf', f'{KHRONOS}/BoomBox/glTF/BoomBox.gltf')
    doc = json.loads(gltf.read_text())
    for item in doc['buffers'] + doc['images']:
        download(f'gltf/BoomBox/{item["uri"]}', f'{KHRONOS}/BoomBox/glTF/{item["uri"]}')
    download('gltf/BoomBox/LICENSE.md', f'{KHRONOS}/BoomBox/README.md')
    cad_source = 'https://raw.githubusercontent.com/tpaviot/pythonocc-demos/master/assets/models'
    download('step/KR600_R2830-4.stp', f'{cad_source}/KR600_R2830-4.stp')
    download('glb/2CylinderEngine.glb', f'{cad_source}/2CylinderEngine.glb')
    splat_source = 'https://raw.githubusercontent.com/playcanvas/engine/main/examples/assets/splats'
    download('sog/apartment.sog', f'{splat_source}/apartment.sog')
    download('sog/apartment-LICENSE.txt', f'{splat_source}/apartment.txt')
    for name, md5 in [('BunnyMesh', '568f871d1a221ba6627569f1e6f9a3f2'),
                      ('EaglePointCloud', 'e4e6c77bc548e7eb7548542a0220ad78')]:
        url = f'https://github.com/isl-org/open3d_downloads/releases/download/20220201-data/{name}.ply'
        data = fetch(url)
        if hashlib.md5(data).hexdigest() != md5:
            raise ValueError(f'{name}: differs from Open3D documented dataset checksum')
        save(f'ply/{name}.ply', data, url, 'Unmodified Open3D reference dataset; upstream MD5 verified')
    save('sources.json', json.dumps(RECORDS, indent=2, ensure_ascii=False).encode(), 'Curated asset manifest')
    print(f'Downloaded/converted {len(RECORDS)} files; attribution and SHA-256 recorded.', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repair-avocado', action='store_true', help='Repair existing Avocado OBJ and update the source manifest offline')
    args = parser.parse_args()
    if args.repair_avocado:
        repair_avocado()
    else:
        main()
