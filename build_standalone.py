"""Bundle src/app.js and vendor libraries into a single file://-safe index.html."""

from __future__ import annotations

import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TEMPLATE = ROOT / "index.template.html"
ESBUILD_VERSION = "0.28.2"


def bundle_app() -> str:
    command = [
        "npx", "--yes", f"esbuild@{ESBUILD_VERSION}",
        str(ROOT / "src" / "app.js"),
        "--bundle", "--format=iife", "--platform=browser", "--target=es2020",
        f"--alias:three={ROOT / 'vendor' / 'three.module.js'}",
    ]
    result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, check=False)
    if result.returncode:
        raise RuntimeError(f"esbuild failed:\n{result.stderr.strip()}")
    return result.stdout.replace("</script", "<\\/script")


def build_standalone(output_path: Path = ROOT / "index.html") -> Path:
    template = TEMPLATE.read_text(encoding="utf-8")
    lucide = (ROOT / "vendor" / "lucide.min.js").read_text(encoding="utf-8")
    lucide = lucide.replace("</script", "<\\/script")
    template = template.replace(
        '<script defer src="./vendor/lucide.min.js"></script>', ""
    )
    scripts = f"<script>{lucide}</script>\n<script>{bundle_app()}</script>\n"
    document = template.replace("<script type=\"module\">\n  </script>", scripts)
    if scripts not in document:
        raise ValueError("template module placeholder not replaced")
    output_path = Path(output_path)
    output_path.write_text(document, encoding="utf-8")
    return output_path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "index.html")
    args = parser.parse_args()
    built = build_standalone(args.output)
    print(f"Built {built} ({built.stat().st_size:,} bytes)")
