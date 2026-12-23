#!/usr/bin/env python3
"""Makes the menu-bar (tray) icons from the app mark (src-tauri/icons/icon.png), with the standard library only.

The mark's bright strokes become the opaque parts of a black template image on transparency, which macOS tints for
light and dark menu bars. `vix-code-attention.png` adds a small dot at the top right for "something needs you".
Run from the repository's root: python3 scripts/tray-icons.py
"""
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "src-tauri/icons/icon.png"
OUT = ROOT / "src-tauri/icons/tray"
SIZE = 44  # 22 pt at 2x: the menu bar's icon height


def read_png(path):
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    pos, idat, width, height = 8, b"", 0, 0
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + length]
        if kind == b"IHDR":
            width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", body)
            assert depth == 8 and color == 6 and interlace == 0, "expects 8-bit RGBA, not interlaced"
        elif kind == b"IDAT":
            idat += body
        pos += 12 + length
    raw, stride, rows, prev = zlib.decompress(idat), width * 4, [], bytearray(width * 4)
    for y in range(height):
        kind, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - 4] if i >= 4 else 0
            b = prev[i]
            c = prev[i - 4] if i >= 4 else 0
            if kind == 1:
                line[i] = (line[i] + a) & 255
            elif kind == 2:
                line[i] = (line[i] + b) & 255
            elif kind == 3:
                line[i] = (line[i] + (a + b) // 2) & 255
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line)
        prev = line
    return width, height, rows


def write_png(path, size, alpha):
    raw = b"".join(b"\x00" + bytes(v for x in range(size) for v in (0, 0, 0, alpha[y][x])) for y in range(size))
    chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def mark(width, height, rows):
    """How strongly each pixel belongs to the mark: bright strokes over the dark tile, 0 outside the tile."""
    out = [[0.0] * width for _ in range(height)]
    for y in range(height):
        for x in range(width):
            r, g, b, a = rows[y][x * 4:x * 4 + 4]
            light = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
            out[y][x] = max(0.0, min(1.0, (light - 0.13) / 0.12)) * a / 255
    return out


def crop_and_scale(strength, size, margin=1):
    ys = [y for y, row in enumerate(strength) if max(row) > 0.5]
    xs = [x for x in range(len(strength[0])) if any(row[x] > 0.5 for row in strength)]
    top, bottom, left, right = min(ys), max(ys) + 1, min(xs), max(xs) + 1
    side = max(bottom - top, right - left)
    cy, cx = (top + bottom) / 2, (left + right) / 2
    top, left = cy - side / 2, cx - side / 2
    inner = size - 2 * margin
    scale = side / inner
    out = [[0] * size for _ in range(size)]
    for y in range(inner):
        for x in range(inner):
            total, count = 0.0, 0
            y0, y1 = int(top + y * scale), int(top + (y + 1) * scale)
            x0, x1 = int(left + x * scale), int(left + (x + 1) * scale)
            for sy in range(max(0, y0), min(len(strength), max(y1, y0 + 1))):
                for sx in range(max(0, x0), min(len(strength[0]), max(x1, x0 + 1))):
                    total += strength[sy][sx]
                    count += 1
            out[y + margin][x + margin] = round(255 * min(1.0, (total / max(count, 1)) * 1.15))
    return out


def with_dot(alpha, size):
    out = [row[:] for row in alpha]
    cx, cy, radius, gap = size - 7.5, 7.5, 6.0, 3.0
    for y in range(size):
        for x in range(size):
            d = ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2) ** 0.5
            if d <= radius + gap:
                out[y][x] = 0  # clear space around the dot so it reads on its own
            cover = max(0.0, min(1.0, radius + 0.5 - d))
            out[y][x] = max(out[y][x], round(255 * cover))
    return out


if __name__ == "__main__":
    width, height, rows = read_png(SOURCE)
    alpha = crop_and_scale(mark(width, height, rows), SIZE)
    OUT.mkdir(parents=True, exist_ok=True)
    write_png(OUT / "vix-code.png", SIZE, alpha)
    write_png(OUT / "vix-code-attention.png", SIZE, with_dot(alpha, SIZE))
    print("wrote", OUT / "vix-code.png", "and", OUT / "vix-code-attention.png")
