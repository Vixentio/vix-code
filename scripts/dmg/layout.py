#!/usr/bin/env python3 -I
"""Writes how Finder shows the disk image: the window's size, the picture behind the two icons, and where they sit.

    scripts/dmg/layout.py <volume name> <DS_Store to write>

Finder keeps this in the volume's .DS_Store, and finds the picture through an alias, which macOS itself makes here on a
small scratch image with the real volume's name. The name carries the version (release-mac.sh): with an older image of the
same name still open, Finder would look for the picture on that one.
"""
import ctypes
import os
import plistlib
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PICTURE = ".background/background.tiff"
WIDTH, HEIGHT, TITLE_BAR = 660, 420, 28
ICON = 128
PLACES = {"Vix Code.app": (165, 214), "Applications": (495, 214)}


def alias(path: str) -> bytes:
    core = ctypes.CDLL("/System/Library/Frameworks/CoreServices.framework/CoreServices")
    ref, handle = ctypes.create_string_buffer(80), ctypes.c_void_p()
    if core.FSPathMakeRef(path.encode(), ref, None) or core.FSNewAlias(None, ref, ctypes.byref(handle)):
        raise SystemExit("macOS made no alias for the picture.")
    core.GetAliasSize.argtypes = [ctypes.c_void_p]
    core.GetAliasSize.restype = ctypes.c_long
    return ctypes.string_at(ctypes.cast(handle, ctypes.POINTER(ctypes.c_void_p))[0], core.GetAliasSize(handle))


def record(name: str, code: str, kind: str, value: bytes) -> bytes:
    return struct.pack(">I", len(name)) + name.encode("utf-16-be") + code.encode() + kind.encode() + value


def blob(data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + data


def store(records: list[bytes]) -> bytes:
    """A .DS_Store with one leaf: blocks sit at powers of two, and each address carries its size's exponent."""
    leaf = struct.pack(">II", 0, len(records)) + b"".join(records)
    size = 12
    while 1 << size < len(leaf):
        size += 1
    root_at, tree_at, leaf_at = 2048, 32, 1 << size
    blocks = [root_at | 11, tree_at | 5, leaf_at | size]
    root = struct.pack(">II", len(blocks), 0) + struct.pack(">256I", *blocks, *[0] * (256 - len(blocks)))
    root += struct.pack(">I", 1) + b"\x04DSDB" + struct.pack(">I", 1)
    # The space left over, by size: what lies between the blocks, then everything after the leaf.
    for power in range(32):
        free = (5 < power < 11) or (11 < power < size) or (size < power < 31)
        root += struct.pack(">II", 1, 1 << power) if free else struct.pack(">I", 0)
    out = bytearray(4 + leaf_at + (1 << size))

    def put(at: int, data: bytes) -> None:
        out[4 + at:4 + at + len(data)] = data

    out[0:4] = struct.pack(">I", 1)
    put(0, b"Bud1" + struct.pack(">III", root_at, 2048, root_at) + bytes.fromhex("0000100c000000870000200b00000000"))
    put(tree_at, struct.pack(">5I", 2, 0, len(records), 1, 0x1000))
    put(root_at, root)
    put(leaf_at, leaf)
    return bytes(out)


def main(volume: str, out: str) -> None:
    work = Path(tempfile.mkdtemp(prefix="vix-dmg-"))
    mount = work / "mount"
    try:
        folder = work / "folder"
        (folder / ".background").mkdir(parents=True)
        shutil.copy(HERE / "background.tiff", folder / PICTURE)
        mount.mkdir()
        run = lambda *words: subprocess.run(words, check=True, stdout=subprocess.DEVNULL)
        run("hdiutil", "create", "-volname", volume, "-srcfolder", str(folder), "-format", "UDZO", str(work / "x.dmg"))
        run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", str(mount), str(work / "x.dmg"))
        try:
            picture = alias(os.path.realpath(mount / PICTURE))
        finally:
            run("hdiutil", "detach", str(mount))
    finally:
        shutil.rmtree(work)
    window = {
        "WindowBounds": f"{{{{240, 160}}, {{{WIDTH}, {HEIGHT + TITLE_BAR}}}}}", "SidebarWidth": 0,
        **{key: False for key in ("ShowSidebar", "ContainerShowSidebar", "ShowToolbar", "ShowTabView", "ShowStatusBar", "ShowPathbar", "PreviewPaneVisibility")},
    }
    icons = {
        "viewOptionsVersion": 1, "arrangeBy": "none", "iconSize": float(ICON), "textSize": 13.0, "labelOnBottom": True,
        "showIconPreview": False, "showItemInfo": False, "gridSpacing": 100.0, "gridOffsetX": 0.0, "gridOffsetY": 0.0,
        "scrollPositionX": 0.0, "scrollPositionY": 0.0, "backgroundType": 2, "backgroundImageAlias": picture,
        "backgroundColorRed": 1.0, "backgroundColorGreen": 1.0, "backgroundColorBlue": 1.0,
    }
    binary = lambda value: blob(plistlib.dumps(value, fmt=plistlib.FMT_BINARY))
    records = [record(".", "bwsp", "blob", binary(window)), record(".", "icvp", "blob", binary(icons)), record(".", "vSrn", "long", struct.pack(">I", 1))]
    records += [record(name, "Iloc", "blob", blob(struct.pack(">II", x, y) + b"\xff" * 6 + b"\0\0")) for name, (x, y) in sorted(PLACES.items(), key=lambda place: place[0].lower())]
    Path(out).write_bytes(store(records))


if __name__ == "__main__":
    main(*sys.argv[1:])
