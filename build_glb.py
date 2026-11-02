"""Build a multi-part GLB from separate STL files."""

import json
import struct
import sys
from pathlib import Path


def read_stl(path):
    data = path.read_bytes()
    if data[:5] == b"solid":
        raise ValueError(f"ASCII STL not supported: {path}")
    count = struct.unpack_from("<I", data, 80)[0]
    expected = 84 + count * 50
    if len(data) != expected:
        raise ValueError(f"STL size mismatch: {path}")
    vertices = []
    indices = []
    vertex_map = {}
    for i in range(count):
        offset = 84 + i * 50
        for j in range(3):
            x, y, z = struct.unpack_from("<fff", data, offset + 12 + j * 12)
            key = (round(x, 6), round(y, 6), round(z, 6))
            if key not in vertex_map:
                vertex_map[key] = len(vertices) // 3
                vertices.extend([x, y, z])
            indices.append(vertex_map[key])
    return vertices, indices


def build_glb(stl_dir, output_path):
    stl_files = sorted(Path(stl_dir).glob("*.stl"))
    if not stl_files:
        raise FileNotFoundError(f"No STL files in {stl_dir}")

    all_vertices = []
    all_indices = []
    meshes = []
    buffer_length = 0

    for stl_file in stl_files:
        vertices, indices = read_stl(stl_file)
        name = stl_file.stem
        vertex_offset = buffer_length
        index_offset = vertex_offset + len(vertices) * 4
        padded_index_offset = (index_offset + 3) & ~3
        padding = padded_index_offset - index_offset
        meshes.append({
            "name": name,
            "vertex_offset": vertex_offset,
            "vertex_count": len(vertices) // 3,
            "index_offset": padded_index_offset,
            "index_count": len(indices),
        })
        all_vertices.append(vertices)
        all_indices.append(indices)
        buffer_length = padded_index_offset + len(indices) * 4

    buffer_length = (buffer_length + 3) & ~3
    buffer = bytearray(buffer_length)
    for i, mesh in enumerate(meshes):
        verts = all_vertices[i]
        idxs = all_indices[i]
        struct.pack_into(f"<{len(verts)}f", buffer, mesh["vertex_offset"], *verts)
        struct.pack_into(f"<{len(idxs)}I", buffer, mesh["index_offset"], *idxs)

    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(meshes)))}],
        "nodes": [],
        "meshes": [],
        "buffers": [{"byteLength": buffer_length}],
        "bufferViews": [],
        "accessors": [],
    }

    for i, mesh in enumerate(meshes):
        vertex_bv = len(gltf["bufferViews"])
        gltf["bufferViews"].append({
            "buffer": 0,
            "byteOffset": mesh["vertex_offset"],
            "byteLength": mesh["vertex_count"] * 12,
            "target": 34962,
        })
        index_bv = len(gltf["bufferViews"])
        gltf["bufferViews"].append({
            "buffer": 0,
            "byteOffset": mesh["index_offset"],
            "byteLength": mesh["index_count"] * 4,
            "target": 34963,
        })
        vertex_acc = len(gltf["accessors"])
        gltf["accessors"].append({
            "bufferView": vertex_bv,
            "componentType": 5126,
            "count": mesh["vertex_count"],
            "type": "VEC3",
            "min": [0, 0, 0],
            "max": [0, 0, 0],
        })
        index_acc = len(gltf["accessors"])
        gltf["accessors"].append({
            "bufferView": index_bv,
            "componentType": 5125,
            "count": mesh["index_count"],
            "type": "SCALAR",
        })
        mesh_idx = len(gltf["meshes"])
        gltf["meshes"].append({
            "name": mesh["name"],
            "primitives": [{
                "attributes": {"POSITION": vertex_acc},
                "indices": index_acc,
                "mode": 4,
            }],
        })
        gltf["nodes"].append({
            "name": mesh["name"],
            "mesh": mesh_idx,
        })

    json_data = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    json_padding = (4 - len(json_data) % 4) % 4
    json_data += b" " * json_padding
    bin_padding = (4 - len(buffer) % 4) % 4
    buffer += b"\x00" * bin_padding
    total_length = 12 + 8 + len(json_data) + 8 + len(buffer)

    output = bytearray()
    output += struct.pack("<III", 0x46546C67, 2, total_length)
    output += struct.pack("<II", len(json_data), 0x4E4F534A)
    output += json_data
    output += struct.pack("<II", len(buffer), 0x004E4942)
    output += buffer

    output_path = Path(output_path)
    output_path.write_bytes(output)
    return output_path


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("Usage: python3 build_glb.py <stl_dir> <output.glb>")
        sys.exit(1)
    result = build_glb(sys.argv[1], sys.argv[2])
    print(f"Built {result} ({result.stat().st_size:,} bytes)")
