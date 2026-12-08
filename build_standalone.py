"""Bundle src/app.js and vendor libraries into a single file://-safe index.html."""

from __future__ import annotations

import argparse
import base64
import gzip
import os
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TEMPLATE = ROOT / "index.template.html"
ESBUILD_VERSION = "0.28.2"


def find_esbuild() -> list[str]:
    win_exe = ROOT / "node_modules" / "@esbuild" / "win32-x64" / "esbuild.exe"
    if win_exe.is_file():
        return [str(win_exe)]
    node_esbuild = ROOT / "node_modules" / "esbuild" / "bin" / "esbuild"
    if node_esbuild.is_file():
        magic = node_esbuild.read_bytes()[:4]
        if magic.startswith(b"\x7fELF") or magic.startswith(b"MZ"):
            return [str(node_esbuild)]
        node_bin = shutil.which("node") or "node"
        return [node_bin, str(node_esbuild)]
    direct = shutil.which("esbuild")
    if direct:
        return ["cmd", "/c", direct] if direct.lower().endswith((".cmd", ".bat")) else [direct]
    exts = (".exe", ".cmd", ".bat") if os.name == "nt" else ("",)
    for ext in exts:
        local_bin = ROOT / "node_modules" / ".bin" / f"esbuild{ext}"
        if local_bin.is_file():
            p = str(local_bin)
            return ["cmd", "/c", p] if p.lower().endswith((".cmd", ".bat")) else [p]
    for candidate in sorted((Path.home() / ".npm" / "_npx").glob("*/node_modules/esbuild/bin/esbuild")):
        if candidate.is_file():
            return [str(candidate)]
    npx_bin = shutil.which("npx") or "npx"
    return (["cmd", "/c", npx_bin] if npx_bin.lower().endswith((".cmd", ".bat")) else [npx_bin]) + [
        "--yes", f"esbuild@{ESBUILD_VERSION}"
    ]


def bundle_app() -> str:
    command = [
        *find_esbuild(),
        str(ROOT / "src" / "app.js"),
        "--bundle", "--format=iife", "--platform=browser", "--target=es2020",
        f"--alias:three={ROOT / 'vendor' / 'three.module.js'}",
    ]
    result = subprocess.run(
        command, cwd=ROOT, capture_output=True, encoding="utf-8", errors="strict", check=False
    )
    if result.returncode:
        raise RuntimeError(f"esbuild failed:\n{result.stderr.strip()}")
    return result.stdout.replace("</script", "<\\/script")


SAMPLE_ASSETS = (
    Path("asset/glb/Duck.glb"),
    Path("asset/sog/skull.sog"),
    Path("asset/urdf/ur5_urdf"),
)


def copy_sample_assets(target_dir: Path) -> list[Path]:
    """桌面版通过应用协议访问 frontendDist，因此需要把首页演示样张一起复制过去。"""
    copied: list[Path] = []
    for rel in SAMPLE_ASSETS:
        source = ROOT / rel
        if not source.exists():
            continue
        destination = target_dir / rel
        if source.is_dir():
            for item in source.rglob("*"):
                if not item.is_file() or item.suffix == ".py":
                    continue
                out = destination / item.relative_to(source)
                out.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(item, out)
                copied.append(out)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
            copied.append(destination)
    return copied


def build_standalone(output_path: Path = ROOT / "index.html") -> Path:
    template = TEMPLATE.read_text(encoding="utf-8")
    lucide = (ROOT / "vendor" / "lucide.min.js").read_text(encoding="utf-8").replace("</script", "<\\/script")
    occt_js_path = ROOT / "vendor" / "occt" / "occt-import-js.js"
    occt_wasm_path = ROOT / "vendor" / "occt" / "occt-import-js.wasm"
    occt_tags = ""
    if occt_js_path.is_file() and occt_wasm_path.is_file():
        occt_js = occt_js_path.read_text(encoding="utf-8").replace("</script", "<\\/script")
        occt_gz = gzip.compress(occt_wasm_path.read_bytes(), compresslevel=9, mtime=0)
        occt_b64 = base64.b64encode(occt_gz).decode("ascii")
        occt_tags = (
            f'<script id="occt-wasm-gz-b64" type="text/plain">{occt_b64}</script>\n'
            f"<script>{occt_js}</script>\n"
        )
    template = template.replace(
        '<script defer src="./vendor/lucide.min.js"></script>', ""
    )
    template = template.replace(
        '<script defer src="./vendor/occt/occt-import-js.js"></script>', ""
    )
    scripts = f"<script>{lucide}</script>\n{occt_tags}<script>{bundle_app()}</script>\n"
    document = template.replace("<script type=\"module\">\n  </script>", scripts)
    if scripts not in document:
        raise ValueError("template module placeholder not replaced")
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(document, encoding="utf-8")
    if output_path.parent.resolve() != ROOT.resolve():
        copied = copy_sample_assets(output_path.parent)
        print(f"Copied {len(copied)} sample asset files into {output_path.parent}")
    return output_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "index.html")
    args = parser.parse_args()
    built = build_standalone(args.output)
    print(f"Built {built} ({built.stat().st_size:,} bytes)")
