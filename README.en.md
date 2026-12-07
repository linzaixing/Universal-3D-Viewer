# Universal 3D Viewer

[![Live demo](https://img.shields.io/badge/%E2%96%B6%20Live%20demo-GitHub%20Pages-0b8888)](https://linzaixing.github.io/Universal-3D-Viewer/)
[![Mirror](https://img.shields.io/badge/Mirror-traesite.cn-4c809f)](https://37objcf8anowu24aupz.traesite.cn/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v1.4.0-0b8888)](https://github.com/linzaixing/Universal-3D-Viewer/releases)

A single-file, offline 3D viewer for meshes, CAD files and 3D Gaussian Splatting. Double-click `index.html` and it runs: no upload, no install, no build server, no account.

[中文说明](./README.md)

![Universal 3D Viewer](./screenshots/car.png)

## Why this project

- **Private by design**: files are parsed locally in the browser and never leave the machine.
- **One tool for everything**: 3DGS, CAD, meshes, point clouds and URDF robots in the same viewport.
- **Zero setup**: a 6.4 MB standalone HTML file, usable offline from a USB stick.
- **Engineering workflows**: assembly tree, explode view, measurements, section clipping and export.
- **Optional desktop builds**: Windows/Linux installers are built by CI with Tauri.

## Supported formats

| Category | Formats |
| --- | --- |
| 3D Gaussian Splatting | `.ply` (SH0–SH4), `.splat`, `.spz` (v1–v3), `.ksplat`, `.sog` (WebP/PNG compressed), mixed-scene global sorting |
| CAD | `.step` / `.stp`, `.igs` / `.iges`, `.brep` (OCCT WASM), `.3mf` |
| Meshes | `.stl`, `.obj` (+ `.mtl` and textures), `.glb` / `.gltf`, `.fbx` (binary/ASCII), `.urdf` with joint sliders |
| Point clouds | `.xyz`, `.pcd` (ascii/binary), `.las` (1.0–1.4 uncompressed), `.pts`, `.asc`, point-only `.ply` |
| Export | GLB, glTF, OBJ+MTL (ZIP), STL, mesh PLY, XYZ, PCD, point-cloud PLY, 3DGS PLY |

Point clouds are voxel-adjacent triangulated on load and can be displayed as solid, wireframe or raw points, then exported back to XYZ/PCD/PLY.

## Feature highlights

- **Assembly inspection**: file → part tree with collapse, per-level visibility and selection; per-part opacity, palette color, XYZ offset (mm) and reset.
- **Explode view**: centroid-proportional or equidistant radial/axis spread, scaled automatically to the model size.
- **Measurement and views**: perspective/orthographic (`P`), six standard views (`0–5`), axis gizmo, distance (`D`) and three-point angle measurement, XYZ section clipping.
- **Materials**: keep original textures/materials or switch to palette coloring; export keeps mesh, point-cloud and 3DGS groups separate.
- **Automatic UI adaptation**: only operations valid for the current model are shown. 3DGS scenes hide mesh/lighting/measure options; single-part models hide explode; sparse point clouds keep raw points when meshing is not possible.
- **URDF**: loaded in meters and normalized to millimeters, with per-joint sliders. Missing mesh assets are reported by filename instead of being replaced with placeholder boxes.
- **Companion files**: drag a whole folder to load `.mtl`, `.bin`, textures and URDF meshes with their relative paths; missing companions are named explicitly.

## Try it

Live demo (GitHub Pages): <https://linzaixing.github.io/Universal-3D-Viewer/>

Mirror (mainland China): <https://37objcf8anowu24aupz.traesite.cn/>

The empty state includes one-click samples: mesh (GLB), CAD (STEP), six-axis robot (URDF) and 3DGS (SPLAT), so you can evaluate the viewer without preparing a file.

### Bundled samples

| Sample | Path |
| --- | --- |
| FANUC LR Mate 200iD six-axis robot (ROS-Industrial, BSD) | `asset/urdf/fanuc_lrmate200id/` |
| Avocado STL (Khronos / Microsoft, CC0) | `asset/stl/Avocado.stl` |
| Bunny mesh and eagle point cloud (Open3D reference data) | `asset/ply/` |
| OBJ + MTL + textures | `asset/obj/male02/` |
| GLB / glTF + BIN + textures (Khronos samples) | `asset/glb/`, `asset/gltf/` |
| 3DGS SPLAT / SOG | `asset/splat/nike.splat`, `asset/sog/skull.sog` |
| 3MF / FBX / STEP / IGES / BREP | `asset/3mf/`, `asset/fbx/`, `asset/step/`, `asset/iges/`, `asset/brep/` |

For the robot, drag the whole `fanuc_lrmate200id` folder into the viewport (or use "Open folder") rather than selecting only the URDF, so the visual/collision STL files are resolved.

Fetch the extended sample set offline:

```bash
python3 tools/fetch_sample_models.py
```

## Quick start

1. Download `index.html` from the [releases page](https://github.com/linzaixing/Universal-3D-Viewer/releases), or build it yourself.
2. Open it in Chrome/Edge — drag a model into the viewport, or use "Add file".
3. For OBJ/glTF/URDF with companion assets, drop the whole folder or use "Open folder".

Path-based loading (`/__fs__/...`) is a local convenience: run `python3 serve.py` and use the printed loopback URL. Browsers block `file://` pages from reading arbitrary disk paths, so use drag-and-drop in that case.

## Build and test

```bash
python3 build_standalone.py          # bundle everything into one index.html
python3 serve.py --port 8788         # optional local server with path loading
python3 -m unittest tests.test_universal_viewer -v
python3 -m unittest tests.test_model_session -v
python3 -m unittest tests.test_avocado_texture -v
```

Tech stack: Three.js 0.185.1 (vendored), occt-import-js (WASM), WebGL2 GLSL3 3DGS pipeline with a Web Worker radix sort, esbuild, Lucide icons; end-to-end tests use Playwright + Chromium.

## License

MIT. Sample assets keep their original licenses, listed in [README.md](./README.md#样张资源asset) and in each asset folder.
