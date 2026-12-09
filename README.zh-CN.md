<p align="right">
  <a href="README.md">English</a> | 简体中文
</p>

<h1 align="center">U3View</h1>

<p align="center">
  <strong>Universal 3D Viewer · 单文件、离线的 3D 查看器，支持 3DGS、CAD、网格、点云与 URDF。</strong><br />
  双击 <code>index.html</code>，拖入模型即可查看 —— 不上传、不安装、不依赖服务器。
</p>

<p align="center">
  <a href="https://linzaixing.github.io/Universal-3D-Viewer/">在线体验</a> ·
  <a href="https://37objcf8anowu24aupz.traesite.cn/">国内镜像</a> ·
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/releases">桌面版下载</a> ·
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/releases/latest">单文件 HTML</a>
</p>

<p align="center">
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/actions/workflows/build-desktop.yml">
    <img src="https://github.com/linzaixing/Universal-3D-Viewer/actions/workflows/build-desktop.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/releases">
    <img src="https://img.shields.io/badge/release-v1.5.5-0b8888" alt="最新版本" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/linzaixing/Universal-3D-Viewer" alt="许可证" />
  </a>
  <a href="https://github.com/linzaixing/Universal-3D-Viewer/stargazers">
    <img src="https://img.shields.io/github/stars/linzaixing/Universal-3D-Viewer?style=flat" alt="Stars" />
  </a>
</p>

<p align="center">
  <img src="./screenshots/car.png" width="880" alt="Universal 3D Viewer" />
</p>

## 功能

- **3DGS**：`.ply`（SH0–SH4）、`.splat`、`.spz`（v1–v3）、`.ksplat`、`.sog`，多模型全局混合排序。
- **CAD**：`.step` / `.stp`、`.igs` / `.iges`、`.brep`（OCCT WASM）、`.3mf`。
- **网格**：`.stl`、`.obj`（含 `.mtl` 与贴图）、`.glb` / `.gltf`、`.fbx`、`.urdf`（关节滑杆）。
- **点云**：`.xyz`、`.pcd`、`.las`（1.0–1.4）、`.pts`、`.asc`、纯点 `.ply`；自动体素三角化，支持实体、线框、点云三种显示模式。
- **工程看图**：模型树、爆炸图、零件透明度/颜色/偏移、两点测距、三点测角、XYZ 剖面。
- **导出**：GLB、glTF、OBJ+MTL（ZIP）、STL、网格/点云 PLY、XYZ、PCD、3DGS PLY。
- **自动适配**：功能栏只显示当前模型可用的操作。

## 快速开始

1. 打开[在线体验](https://linzaixing.github.io/Universal-3D-Viewer/)，或从 [Releases](https://github.com/linzaixing/Universal-3D-Viewer/releases) 下载 `index.html`。
2. 拖入模型到视口，或点击「添加文件」。
3. OBJ、glTF、URDF 等带伴随资源的模型，请整目录拖入。

在线页面空场景提供一键样张：UR5 机械臂（URDF）、鸭子（GLB）、3DGS 扫描（SOG）。

## 构建与测试

```bash
python3 build_standalone.py          # 打包为单文件 index.html
python3 serve.py --port 8788         # 可选：支持路径加载的本地服务
python3 -m unittest tests.test_universal_viewer -v
python3 -m unittest tests.test_model_session -v
```

## 技术栈

Three.js 0.185.1（vendored） · occt-import-js（WASM） · WebGL2 GLSL3 3DGS 管线 + Worker 基数排序 · esbuild · Lucide · Playwright。

## 样张与许可

样张位于 [`asset/`](./asset)，按各自原始许可使用。项目采用 [MIT](./LICENSE) 许可。
