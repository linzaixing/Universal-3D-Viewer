# 通用 3D 查看器 (Universal 3D Viewer)

单文件本地 3D 模型与 3DGS 高斯泼溅查看工具：双击 `index.html` 即可离线使用，不上传任何文件，不依赖外部构建服务。

[![在线体验](https://img.shields.io/badge/%E2%96%B6%20%E5%9C%A8%E7%BA%BF%E4%BD%93%E9%AA%8C-GitHub%20Pages-0b8888)](https://linzaixing.github.io/Universal-3D-Viewer/)
[![国内镜像](https://img.shields.io/badge/%E5%9B%BD%E5%86%85%E9%95%9C%E5%83%8F-traesite.cn-4c809f)](https://37objcf8anowu24aupz.traesite.cn/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v1.4.0-0b8888)](https://github.com/linzaixing/Universal-3D-Viewer/releases)

**在线体验**：<https://linzaixing.github.io/Universal-3D-Viewer/> · 国内镜像：<https://37objcf8anowu24aupz.traesite.cn/>（打开后可直接点「网格示例 / CAD 示例 / 六轴机械臂 / 3DGS 扫描」样张按钮，无需自备模型） · **English**：[README.en.md](./README.en.md)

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

## 样张资源（`asset/`）

模型、材质、贴图及许可证按格式直接存放在 `asset/` 下。当前资源库已精简，以下路径对应实际保留的样张。

| 样张 | 路径 | 来源与说明 |
| --- | --- | --- |
| **FANUC LR Mate 200iD 六轴机械臂** | `asset/urdf/fanuc_lrmate200id/` | ROS-Industrial，BSD；完整六关节运动链、7 份视觉 STL 和 7 份碰撞 STL |
| Avocado STL | `asset/stl/Avocado.stl` | Khronos / Microsoft，CC0；由 GLB 转换，STL 不含贴图 |
| 高精度兔子网格 | `asset/ply/BunnyMesh.ply` | Open3D 参考数据集 |
| 鹰扫描点云 | `asset/ply/EaglePointCloud.ply` | Open3D 参考数据集 |
| OBJ + MTL + 贴图 | `asset/obj/male02/` | three.js 示例模型 |
| OBJ 几何样张 | `asset/obj/cerberus/Cerberus.obj` | three.js 示例模型，上游未提供配套 MTL |
| GLB | `asset/glb/Duck.glb` | Khronos glTF-Sample-Assets |
| glTF + BIN + 贴图 | `asset/gltf/BoxTextured/` | Khronos glTF-Sample-Assets |
| 3DGS SPLAT | `asset/splat/nike.splat` | Hugging Face cakewalk/splat-data |
| 3DGS SOG | `asset/sog/skull.sog` | PlayCanvas Engine 示例样张 |
| 3MF | `asset/3mf/cube_gears.3mf` | 3MF Consortium 3mf-samples |
| FBX | `asset/fbx/Samba Dancing.fbx` | three.js 示例模型 |
| STEP | `asset/step/as1_pe_203.stp` | tpaviot/pythonocc-demos |
| IGES | `asset/iges/surf114.igs` | tpaviot/pythonocc-demos |
| BREP | `asset/brep/Motor-c.brep` | tpaviot/pythonocc-demos |

**机械臂使用方法**：将 `fanuc_lrmate200id` 整个目录拖入视口，或点击“打开文件夹”选择该目录；不要只选其中的 URDF。目录拖放会递归读取子目录并保留相对路径，视觉/碰撞网格作为 URDF 的依赖加载，许可证和 Xacro 等说明文件不会被当成模型。加载后左侧显示六个关节滑杆，拖动即可操作机械臂。

![六轴机械臂加载效果](screenshots/fanuc-six-axis.png)

下载扩展样张并写入 `asset/`，同时生成来源和校验清单：

```bash
python3 tools/fetch_sample_models.py
```

如已取得 `asset/glb/Avocado.glb`，可离线生成修正后的 OBJ 并更新样张校验信息：

```bash
python3 tools/fetch_sample_models.py --repair-avocado
```

OBJ、glTF 和 URDF 请带上配套资源整目录载入。数据集按其原始来源的使用条款使用。

## 构建与测试

```bash
python3 build_standalone.py          # 打包生成自包含单文件 index.html
python3 serve.py --port 8788         # 可选：启动支持路径加载的本地回环服务
python3 -m unittest tests.test_universal_viewer -v
python3 -m unittest tests.test_model_session -v  # 状态重置、能力隐藏、六轴机械臂与新样张
python3 -m unittest tests.test_avocado_texture -v  # 保留 Avocado GLB/OBJ 时验证贴图方向，未保留时跳过
```

技术栈：Three.js 0.185.1（vendored）、occt-import-js（WASM）、WebGL2 GLSL3 3DGS 渲染管线 + Web Worker 异步基数排序、esbuild 打包、Lucide 图标；测试使用 Playwright + Chromium 端到端验证。
