# 通用 3D 查看器 (Universal 3D Viewer)

单文件本地 3D 模型与 3DGS 高斯泼溅查看工具：双击 `index.html` 即可离线使用，不上传任何文件，不依赖外部构建服务。

![效果展示](./screenshots/car.png)

## 核心特性

- **多格式支持**：
  - **3D Gaussian Splatting (3DGS)**：`.ply`（自动识别并支持 SH0–SH4 球谐分级着色）、`.splat`、`.spz`（v1–v3）、`.ksplat`、`.sog`（WebP/PNG 压缩高斯与高阶 SH），支持多 3DGS 全局混合排序渲染。
  - **CAD / 工程与通用网格**：`.step` / `.stp` / `.igs` / `.iges` / `.brep`（内嵌 OCCT WASM 实体解析）、`.stl`、`.obj`（含 `.mtl` 与纹理贴图）、`.glb` / `.gltf`、`.3mf`、`.fbx`（二进制/ASCII）、`.urdf`（运动学树解析与关节滑杆控制）。
  - **点云**：`.xyz` / `.pcd`（ascii / binary）/ `.las`（1.0–1.4 未压缩）/ `.pts` / `.asc` 以及无 `face` 元素的 `.ply` 点云导入；载入后自动体素邻接三角化生成显示网格，可切换“实体（网格面）/ 线框（网格边）/ 点云（原始点）”三种显示模式，并支持 XYZ / PCD / 点云 PLY 导出。
- **工程看图与装配操作**：
  - 爆炸图：质心比例/等距径向与 X/Y/Z 轴向展开，滑杆按相对模型尺寸自动定比例；不提供毫米绝对值输入，避免不同量级模型互相错位。
  - 模型结构树：文件 → 零件两级层级，支持折叠、逐级显隐与选中；零件属性在左侧独立面板中编辑。
  - 零件属性：可见性、透明度、色板颜色、XYZ 偏移（mm）与复位，选中后即时生效。
  - 视图与测量：透视/正交切换（`P`）、六向标准视角（`0–5`）、3D 坐标轴指示器、显示模式（实体/线框/点云，`W` 循环）、网格（`G`）、XYZ 剖面切割、两点测距与三点测角（`D`）。
  - 材质与导出：支持保留原材质/贴图或色板着色切换；导出按“网格 / 点云 / 3DGS”分组——网格含 GLB、单文件 glTF、OBJ+MTL（ZIP）、STL、网格 PLY，点云含 XYZ、PCD、点云 PLY，3DGS 含 PLY；均走系统保存对话框（可改路径与文件名，浏览器不支持时回退到下载目录）。
  - 贴图加载：OBJ 需与 `.mtl`、贴图一起选择；可点“打开文件夹”整包载入，缺失伴随文件时会提示具体文件名。单文件 glTF 的外部 `.bin` 与贴图也会按文件名自动匹配。
- **界面布局**：顶部为文件入口与功能栏（爆炸、编辑、显示、测量、剖切、视角、导出，其中四组收纳为下拉菜单），左侧固定为模型结构与零件属性，右侧为三维视口。

### 加载和功能自动适配

- 选择文件、打开文件夹、拖放或通过本地路径加载新模型时，自动替换旧场景，并重置视角、透视/正交、缩放、背景、灯光、显示模式、材质、爆炸距离与方向、移动/测量/剖切、树折叠和撤销记录。一次选择多个模型仍作为同一个新场景加载。
- 功能栏只显示当前模型可用的操作：3DGS 场景隐藏网格/线框、网格材质/灯光、基于表面的测距及非高斯导出；保留视角、剖切、移动和 3DGS PLY 导出。
- 普通点云仅在确实生成了网格后提供实体、线框和网格导出；大点云或无法网格化的稀疏点云保留原始点显示及点云导出。单零件隐藏无效的爆炸入口。
- URDF 按米制定义载入，查看器统一换算为毫米；缺失网格时明确指出资源文件，避免用小方块冒充完整机器人。

## 样张模型（`models/`）

### 推荐：新采集的高质量样张

优先使用 `models/high_quality/`。新样张的下载地址、字节数、SHA-256 和格式转换说明见 [sources.json](models/high_quality/sources.json)。

| 样张 | 路径 | 来源与说明 |
| --- | --- | --- |
| **FANUC LR Mate 200iD 六轴机械臂** | `models/high_quality/urdf/fanuc_lrmate200id/` | ROS-Industrial，BSD；完整六关节运动链、7 份视觉 STL 和 7 份碰撞 STL，保留原始网格与运动学参数 |
| Avocado 带贴图 GLB | `models/high_quality/glb/Avocado.glb` | Khronos / Microsoft，CC0；原始 PBR 贴图 |
| BoomBox 带贴图 GLB | `models/high_quality/glb/BoomBox.glb` | Khronos / Microsoft，CC0；包含法线、金属粗糙度及发光贴图 |
| BoomBox 外部资源 glTF | `models/high_quality/gltf/BoomBox/` | 原始 glTF、BIN 及四张贴图，完整资源包 |
| Avocado OBJ + MTL + 贴图 | `models/high_quality/obj/Avocado/` | 从同源 GLB 转换，保留原始 UV、法线与基础颜色贴图；完整 PBR 仍在 GLB 中 |
| Avocado STL / 网格 PLY | `models/high_quality/stl/Avocado.stl`、`models/high_quality/ply/Avocado.ply` | 同源模型格式转换，保留拓扑；STL 不含颜色 |
| 高精度兔子网格 | `models/high_quality/ply/BunnyMesh.ply` | Open3D 参考数据集，原始文件及官方 MD5 校验 |
| 鹰扫描点云 | `models/high_quality/ply/EaglePointCloud.ply` | Open3D 参考数据集，原始文件及官方 MD5 校验 |
| KUKA KR600 机械臂 CAD | `models/high_quality/step/KR600_R2830-4.stp` | pythonocc-demos 的完整 STEP 工程样张；静态 CAD，不含 URDF 关节 |
| 双缸发动机装配 | `models/high_quality/glb/2CylinderEngine.glb` | pythonocc-demos 多零件装配样张，用于模型树与爆炸图 |
| 公寓 3DGS | `models/high_quality/sog/apartment.sog` | PlayCanvas / Stephane Agullo，CC-BY-4.0；随附原作者与许可证说明 |

**机械臂使用方法**：将 `fanuc_lrmate200id` 整个目录拖入视口，或点击“打开文件夹”选择该目录；不要只选其中的 URDF。目录拖放会递归读取子目录并保留相对路径，视觉/碰撞网格作为 URDF 的依赖加载，许可证和 Xacro 等说明文件不会被当成模型。加载后左侧显示六个关节滑杆，拖动即可操作机械臂。

![六轴机械臂加载效果](screenshots/fanuc-six-axis.png)

重新下载及生成推荐样张：

```bash
python3 tools/fetch_sample_models.py
```

下列既有样张继续保留用于兼容性回归。它们与推荐样张分别记录来源；Open3D 数据集按其原始来源的使用条款使用。

`models/` 下按格式各放一份来自开源仓库或公开平台的样张，用于本地回归验证；均可直接拖入视口（OBJ / glTF / URDF 请用“打开文件夹”带上伴随文件）。

| 格式 | 文件 | 来源 |
| --- | --- | --- |
| STL（二进制） | `models/stl/pr2_head_pan.stl` | three.js 示例模型 |
| OBJ + MTL + 贴图 | `models/obj/male02/` | three.js 示例模型 |
| PLY（网格） | `models/ply_mesh/dolphins.ply` | three.js 示例模型 |
| PLY（3DGS 高斯） | `models/ply_3dgs/luigi.ply` | Hugging Face `dylanebert/3dgs` |
| SPLAT | `models/splat/nike.splat` | Hugging Face `cakewalk/splat-data` |
| SPZ | `models/spz/hornedlizard.spz` | Niantic `spz` samples |
| KSPLAT | `models/ksplat/floorplan.ksplat` | GitHub `krishBuilds/vrestate-ksplat-viewer` |
| SOG | `models/sog/skull.sog` | PlayCanvas Engine `examples/assets/splats` |
| 3MF | `models/3mf/cube_gears.3mf` | 3MF Consortium `3mf-samples` |
| FBX | `models/fbx/Samba Dancing.fbx` | three.js 示例模型 |
| URDF | `models/urdf/06-flexible.urdf` | ROS `urdf_tutorial` |
| STEP | `models/step/as1_pe_203.stp` | `tpaviot/pythonocc-demos` |
| IGES | `models/iges/surf114.igs` | `tpaviot/pythonocc-demos` |
| BREP | `models/brep/Motor-c.brep` | `tpaviot/pythonocc-demos` |
| GLB | `models/glb/Duck.glb` | Khronos `glTF-Sample-Assets` |
| glTF（外部 .bin + 贴图） | `models/gltf/BoxTextured/` | Khronos `glTF-Sample-Assets` |
| XYZ 点云 | `models/xyz/data.xyz` | PDAL `test/data/gdal` |
| PCD 点云 | `models/pcd/bunny.pcd` | PCL `test` |
| LAS 点云 | `models/las/1.2-with-color.las` | PDAL `test/data/las` |

> 说明：`models/obj/cerberus/Cerberus.obj`（上游无 MTL）与 `models/spz/biker.spz`（SPZ v4，当前解析器支持 v1–v3）为抓取过程中的附加样本，未列入上表。

## 构建与测试

```bash
python3 build_standalone.py          # 打包生成自包含单文件 index.html
python3 serve.py --port 8788         # 可选：启动支持路径加载的本地回环服务
python3 -m unittest tests.test_universal_viewer -v
python3 -m unittest tests.test_model_session -v  # 状态重置、能力隐藏、六轴机械臂与新样张
```

技术栈：Three.js 0.185.1（vendored）、occt-import-js（WASM）、WebGL2 GLSL3 3DGS 渲染管线 + Web Worker 异步基数排序、esbuild 打包、Lucide 图标；测试使用 Playwright + Chromium 端到端验证。
