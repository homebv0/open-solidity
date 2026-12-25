#!/usr/bin/env python3
"""Create a universal VS Code VSIX without requiring the vsce npm package."""
from __future__ import annotations

import json
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PACKAGE = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
OUT = ROOT / f"{PACKAGE['name']}-{PACKAGE['version']}.vsix"

INCLUDED_FILES = [
    "package.json",
    "README.md",
    "LICENSE",
    "language-configuration.json",
    "package.nls.json",
]
INCLUDED_DIRS = ["dist", "icons", "snippets", "syntaxes", "webview"]


def xml_text(value: str) -> str:
    return (value or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def build_manifest() -> bytes:
    ns = "http://schemas.microsoft.com/developer/vsx-schema/2011"
    ET.register_namespace("", ns)
    root = ET.Element(f"{{{ns}}}PackageManifest", {"Version": "2.0.0"})
    metadata = ET.SubElement(root, f"{{{ns}}}Metadata")
    ET.SubElement(metadata, f"{{{ns}}}Identity", {
        "Language": "en-US",
        "Id": PACKAGE["name"],
        "Version": PACKAGE["version"],
        "Publisher": PACKAGE["publisher"],
    })
    ET.SubElement(metadata, f"{{{ns}}}DisplayName").text = PACKAGE.get("displayName", PACKAGE["name"])
    description = ET.SubElement(metadata, f"{{{ns}}}Description", {"{http://www.w3.org/XML/1998/namespace}space": "preserve"})
    description.text = PACKAGE.get("description", "")
    ET.SubElement(metadata, f"{{{ns}}}Tags").text = ",".join(PACKAGE.get("keywords", []))
    ET.SubElement(metadata, f"{{{ns}}}Categories").text = ",".join(PACKAGE.get("categories", []))
    ET.SubElement(metadata, f"{{{ns}}}GalleryFlags").text = "Public"
    props = ET.SubElement(metadata, f"{{{ns}}}Properties")
    ET.SubElement(props, f"{{{ns}}}Property", {
        "Id": "Microsoft.VisualStudio.Code.Engine",
        "Value": PACKAGE.get("engines", {}).get("vscode", "*"),
    })

    installation = ET.SubElement(root, f"{{{ns}}}Installation")
    ET.SubElement(installation, f"{{{ns}}}InstallationTarget", {"Id": "Microsoft.VisualStudio.Code"})
    ET.SubElement(root, f"{{{ns}}}Dependencies")
    assets = ET.SubElement(root, f"{{{ns}}}Assets")
    ET.SubElement(assets, f"{{{ns}}}Asset", {
        "Type": "Microsoft.VisualStudio.Code.Manifest",
        "Path": "extension/package.json",
        "Addressable": "true",
    })
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def content_types() -> bytes:
    xml = '''<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json" />
  <Default Extension="js" ContentType="application/javascript" />
  <Default Extension="css" ContentType="text/css" />
  <Default Extension="html" ContentType="text/html" />
  <Default Extension="svg" ContentType="image/svg+xml" />
  <Default Extension="png" ContentType="image/png" />
  <Default Extension="md" ContentType="text/markdown" />
  <Default Extension="txt" ContentType="text/plain" />
  <Default Extension="xml" ContentType="text/xml" />
  <Default Extension="sol" ContentType="text/plain" />
  <Default Extension="yul" ContentType="text/plain" />
  <Default Extension="vsixmanifest" ContentType="text/xml" />
</Types>'''
    return xml.encode("utf-8")


def gather_files() -> list[Path]:
    files: list[Path] = []
    for relative in INCLUDED_FILES:
        path = ROOT / relative
        if path.is_file():
            files.append(path)
    for relative_dir in INCLUDED_DIRS:
        directory = ROOT / relative_dir
        if not directory.exists():
            continue
        for path in directory.rglob("*"):
            if path.is_file() and path.relative_to(ROOT).as_posix() != "webview/index.html":
                files.append(path)
    return sorted(files, key=lambda p: p.relative_to(ROOT).as_posix())


def main() -> None:
    for required in (
        ROOT / "dist/desktop/extension.js",
        ROOT / "dist/web/extension.js",
        ROOT / "webview/panel.bundle.js",
    ):
        if not required.is_file():
            raise SystemExit(f"Missing build output: {required}. Run `npm run build` first.")
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        archive.writestr("[Content_Types].xml", content_types())
        archive.writestr("extension.vsixmanifest", build_manifest())
        for path in gather_files():
            archive.write(path, "extension/" + path.relative_to(ROOT).as_posix())
    print(f"Created {OUT.name} ({OUT.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
