# 通用模型查看器

单文件本地 3D 查看工具：双击 `index.html` 即可使用，不上传任何文件，不依赖构建工具。

功能清单：

- 载入 STL / OBJ / PLY / GLB（含内嵌 GLTF）：多文件选择、拖拽到视口、或输入路径/URL 加载。
- 路径加载：浏览器安全模型禁止 `file://` 页面按路径读盘，因此绝对路径加载需先启动本地回环服务：

  ```bash
  cd /home/opencode/code/universal-model-viewer
  python3 serve.py            # 默认 http://127.0.0.1:8788/
  ```

  然后在该地址的页面里粘贴绝对路径（如 `/home/opencode/code/balance-bot/cad-final/assembly/balance_bot_assembly.stl`）并点“加载”。服务以 `/__fs__/<路径>` 路由读盘，仅允许网格扩展名，其它扩展名返回 403。双击 `index.html`（file://）时若提交路径，页面会给出上述步骤的覆盖提示；此时仍可用“打开文件”或拖拽载入。
- 爆炸图：滑杆 0–100%，按零件质心相对装配中心的方向展开。
- 自由拖动零件：移动模式下点选零件并在视口内拖拽（相机平面投影），或用 X/Y/Z 偏移输入；支持单选复位与全部复位。
- 零件清单：显隐开关、色标、点选；状态栏显示零件数、三角面数与包围盒尺寸（mm）。
- 相机：轨道旋转/缩放/平移，适配视口按钮。

运行与重新构建：

```bash
python3 build_standalone.py          # 由 index.template.html + src/app.js 生成单文件 index.html
python3 serve.py --port 8788         # 可选：启用路径加载的本地回环服务
PYTHONPATH=<含 playwright 的环境> python3 -m unittest tests.test_universal_viewer -v
```

技术栈：Three.js 0.185.1（vendored）、esbuild 打包、Lucide 图标；测试用 Playwright + Chromium 验证真实 WebGL 渲染、爆炸与拖拽行为。`tests/fixtures/` 为小型测试网格。
