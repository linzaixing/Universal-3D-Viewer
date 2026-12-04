# 通用模型查看器 (Universal Model Viewer)

单文件本地 3D 模型与 3DGS 高斯泼溅查看工具：双击 `index.html` 即可离线使用，不上传任何文件，不依赖外部构建服务。

![效果展示](./screenshots/car.png)

## 核心特性

- **多格式支持**：
  - **3D Gaussian Splatting (3DGS)**：`.ply`（自动识别并支持 SH0–SH4 球谐分级着色、e3nn / COLMAP 轴序切换）、`.splat`、`.spz`（v1–v3）、`.ksplat`、`.sog`（WebP/PNG 压缩高斯与高阶 SH），支持多 3DGS 全局混合排序渲染。
  - **CAD / 工程与通用网格**：`.step` / `.stp` / `.igs` / `.iges` / `.brep`（内嵌 OCCT WASM 实体解析）、`.stl`、`.obj`（含 `.mtl` 与纹理贴图）、`.glb` / `.gltf`、`.3mf`、`.fbx`（二进制/ASCII）、`.urdf`（运动学树解析与关节滑杆控制）。
- **工程看图与装配操作**：
  - 爆炸图：径向/按轴向展开，支持精确距离（mm）输入与确定性防抖；支持单文件 STL 连通体自动拆分。
  - 自由拖动与历史记录：移动模式下点选拖动或输入 X/Y/Z 偏移；支持单选/全部复位及 `Ctrl+Z` / `Ctrl+Y` 撤销重做。
  - 视图与测量：透视/正交切换（`P`）、六向标准视角（`0–5`）、3D 坐标轴指示器、线框（`W`）、网格（`G`）、XYZ 剖面切割、两点测距与三点测角（`D`）。
  - 材质与导出：支持保留原材质/贴图或色板着色切换；支持导出场景为 `.glb` 或带当前 SH 等级的 3DGS `.ply`。
- **路径加载**：浏览器安全模型禁止 `file://` 页面直接按绝对路径读盘，如需通过路径框加载本地磁盘路径，可启动本地回环服务：

  ```bash
  cd /path/to/universal_model_viewer
  python3 serve.py            # 默认 http://127.0.0.1:8788/
  ```

  然后在该地址页面中输入本地路径并点击“加载”。服务通过 `/__fs__/<路径>` 仅放行模型/纹理扩展名，其它文件返回 `403`。

## 构建与测试

```bash
python3 build_standalone.py          # 打包生成自包含单文件 index.html
python3 serve.py --port 8788         # 可选：启动支持路径加载的本地回环服务
python3 -m unittest tests.test_universal_viewer -v
```

技术栈：Three.js 0.185.1（vendored）、occt-import-js（WASM）、WebGL2 GLSL3 3DGS 渲染管线 + Web Worker 异步基数排序、esbuild 打包、Lucide 图标；测试使用 Playwright + Chromium 端到端验证。
