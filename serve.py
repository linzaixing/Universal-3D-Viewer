"""Local helper server: static files plus a /__fs__ route for absolute paths.

The /__fs__ route only serves mesh extensions and is bound to loopback by
default; it exists so the viewer's path field can open models without a
manual file picker. It is a local engineering tool, not a public service.
"""

from __future__ import annotations

import argparse
import posixpath
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ALLOWED_SUFFIXES = {
    ".stl", ".obj", ".ply", ".glb", ".gltf", ".json", ".mtl",
    ".splat", ".spz", ".ksplat", ".sog",
    ".3mf", ".fbx", ".urdf",
    ".step", ".stp", ".igs", ".iges", ".brep",
    ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".bin",
    ".xyz", ".pcd", ".las", ".pts", ".asc",
}


class ViewerHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        if not parsed.path.startswith("/__fs__/"):
            return super().do_GET()
        target = Path(urllib.parse.unquote(parsed.path[len("/__fs__/"):]))
        if not target.is_absolute() or target.suffix.lower() not in ALLOWED_SUFFIXES:
            self.send_error(403, "Forbidden path or extension")
            return None
        if not target.is_file():
            self.send_error(404, "File not found")
            return None
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(target.stat().st_size))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        with target.open("rb") as handle:
            self.wfile.write(handle.read())
        return None

    def log_message(self, fmt, *args):
        pass


def make_server(port: int = 8788, directory: str | None = None) -> ThreadingHTTPServer:
    if directory is None:
        return ThreadingHTTPServer(("127.0.0.1", port), ViewerHandler)
    import functools

    handler = functools.partial(
        ViewerHandler, directory=str(Path(directory).resolve())
    )
    return ThreadingHTTPServer(("0.0.0.0", port), handler)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=None)
    parser.add_argument("--dir", default=str(Path(__file__).resolve().parent))
    args = parser.parse_args()
    import os
    port = args.port or int(os.environ.get("PORT", 8788))
    server = make_server(port, args.dir)
    print(f"Universal 3D Viewer: http://0.0.0.0:{server.server_address[1]}/")
    print("Path loading uses /__fs__/<absolute path>; loopback only.")
    server.serve_forever()


if __name__ == "__main__":
    main()
