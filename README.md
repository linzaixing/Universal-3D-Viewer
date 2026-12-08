<p align="right">
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center">U3View</h1>

<p align="center">
  <strong>Universal 3D Viewer — an offline, single-file 3D viewer for 3DGS, CAD, meshes, point clouds and URDF.</strong><br />
  Open <code>index.html</code> and drag a model in — no upload, no install, no server.
</p>

<p align="center">
  <a href="https://linzaixing.github.io/Universal-3D-Viewer/">Live demo</a> ·
  <a href="https://37objcf8anowu24aupz.traesite.cn/">Mirror</a> ·
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/releases">Desktop downloads</a> ·
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/releases/latest">Single-file HTML</a>
</p>

<p align="center">
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/actions/workflows/build-desktop.yml">
    <img src="https://github.com/linzaixing/Universal-3D-Viewer/actions/workflows/build-desktop.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/releases">
    <img src="https://img.shields.io/badge/release-v1.5.4-0b8888" alt="Latest release" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/linzaixing/Universal-3D-Viewer" alt="License" />
  </a>
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/stargazers">
    <img src="https://img.shields.io/github/stars/linzaixing/Universal-3D-Viewer?style=flat" alt="Stars" />
  </a>
</p>

<p align="center">
  <img src="./screenshots/car.png" width="880" alt="Universal 3D Viewer" />
</p>

## Features

- **3DGS**: `.ply` (SH0–SH4), `.splat`, `.spz` (v1–v3), `.ksplat`, `.sog`, with mixed-scene global sorting.
- **CAD**: `.step` / `.stp`, `.igs` / `.iges`, `.brep` (OCCT WASM), `.3mf`.
- **Meshes**: `.stl`, `.obj` with `.mtl` and textures, `.glb` / `.gltf`, `.fbx`, `.urdf` with joint sliders.
- **Point clouds**: `.xyz`, `.pcd`, `.las` (1.0–1.4), `.pts`, `.asc`, point-only `.ply`; voxel meshing with solid, wireframe and point modes.
- **Inspection**: assembly tree, explode view, per-part opacity/color/offset, distance and angle measurement, XYZ section clipping.
- **Export**: GLB, glTF, OBJ+MTL (ZIP), STL, mesh and point-cloud PLY, XYZ, PCD, 3DGS PLY.
- **Adaptive UI**: only operations valid for the loaded model are shown.

## Quick start

1. Open the [live demo](https://linzaixing.github.io/Universal-3D-Viewer/), or download `index.html` from [Releases](https://github.com/linzaixing/Universal-3D-Viewer/releases).
2. Drag a model into the viewport, or click **Add file**.
3. For OBJ, glTF or URDF with companion files, drop the whole folder.

The demo's empty state includes one-click samples: a UR5 robot (URDF), Duck (GLB) and a 3DGS scan (SOG).

## Build and test

```bash
python3 build_standalone.py          # bundle everything into one index.html
python3 serve.py --port 8788         # optional local server with path loading
python3 -m unittest tests.test_universal_viewer -v
python3 -m unittest tests.test_model_session -v
```

## Tech stack

Three.js 0.185.1 (vendored) · occt-import-js (WASM) · WebGL2 GLSL3 3DGS pipeline with a worker radix sort · esbuild · Lucide · Playwright.

## Samples and license

Sample models live in [`asset/`](./asset) under their original licenses. The viewer is [MIT](LICENSE) licensed.
