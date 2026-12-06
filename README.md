# 通用模型查看器 (Universal Model Viewer)

单文件本地 3D 模型与 3DGS 高斯泼溅查看工具：双击 `index.html` 即可离线使用，不上传任何文件，不依赖外部构建服务。

![效果展示](./screenshots/car.png)

## 核心特性

- **多格式支持**：
  - **3D Gaussian Splatting (3DGS)**：`.ply`（自动识别并支持 SH0–SH4 球谐分级着色）、`.splat`、`.spz`（v1–v3）、`.ksplat`、`.sog`（WebP/PNG 压缩高斯与高阶 SH），支持多 3DGS 全局混合排序渲染。
  - **CAD / 工程与通用网格**：`.step` / `.stp` / `.igs` / `.iges` / `.brep`（内嵌 OCCT WASM 实体解析）、`.stl`、`.obj`（含 `.mtl` 与纹理贴图）、`.glb` / `.gltf`、`.3mf`、`.fbx`（二进制/ASCII）、`.urdf`（运动学树解析与关节滑杆控制）。
- **工程看图与装配操作**：
  - 爆炸图：质心比例/等距径向与 X/Y/Z 轴向展开，滑杆按相对模型尺寸自动定比例；不提供毫米绝对值输入，避免不同量级模型互相错位。
  - 模型结构树：文件 → 零件两级层级，支持折叠、逐级显隐与选中；零件属性在左侧独立面板中编辑。
  - 零件属性：可见性、透明度、色板颜色、XYZ 偏移（mm）与复位，选中后即时生效。
  - 视图与测量：透视/正交切换（`P`）、六向标准视角（`0–5`）、3D 坐标轴指示器、线框（`W`）、网格（`G`）、XYZ 剖面切割、两点测距与三点测角（`D`）。
  - 材质与导出：支持保留原材质/贴图或色板着色切换；导出支持 GLB、单文件 glTF、OBJ+MTL（ZIP）、STL、网格 PLY、3DGS PLY，均走系统保存对话框（可改路径与文件名，浏览器不支持时回退到下载目录）。
  - 贴图加载：OBJ 需与 `.mtl`、贴图一起选择；可点“打开文件夹”整包载入，缺失伴随文件时会提示具体文件名。单文件 glTF 的外部 `.bin` 与贴图也会按文件名自动匹配。
- **界面布局**：顶部为文件入口与功能栏（爆炸、编辑、显示、测量、剖切、视角、导出，其中四组收纳为下拉菜单），左侧固定为模型结构与零件属性，右侧为三维视口。

## 构建与测试

```bash
python3 build_standalone.py          # 打包生成自包含单文件 index.html
python3 serve.py --port 8788         # 可选：启动支持路径加载的本地回环服务
python3 -m unittest tests.test_universal_viewer -v
```

技术栈：Three.js 0.185.1（vendored）、occt-import-js（WASM）、WebGL2 GLSL3 3DGS 渲染管线 + Web Worker 异步基数排序、esbuild 打包、Lucide 图标；测试使用 Playwright + Chromium 端到端验证。
