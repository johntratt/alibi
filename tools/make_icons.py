"""Render Alibi's icon (same geometry as icons/icon.svg) to PNGs with no dependencies."""
import math
import struct
import sys
import zlib


def cubic(p0, p1, p2, p3, n=24):
    pts = []
    for i in range(1, n + 1):
        t = i / n
        u = 1 - t
        x = u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


# Shield: M64 16 L101 29.5 V59 C101 84 86 102 64 112 C42 102 27 84 27 59 V29.5 Z
SHIELD = [(64, 16), (101, 29.5), (101, 59)]
SHIELD += cubic((101, 59), (101, 84), (86, 102), (64, 112))
SHIELD += cubic((64, 112), (42, 102), (27, 84), (27, 59))
SHIELD += [(27, 29.5)]

# Mask: M33 54 C38 44 51 44 64 51 C77 44 90 44 95 54 C99 62 96 72 87 74 C78 76 71 70 64 67
#       C57 70 50 76 41 74 C32 72 29 62 33 54 Z
MASK = [(33, 54)]
for seg in [((33, 54), (38, 44), (51, 44), (64, 51)), ((64, 51), (77, 44), (90, 44), (95, 54)),
            ((95, 54), (99, 62), (96, 72), (87, 74)), ((87, 74), (78, 76), (71, 70), (64, 67)),
            ((64, 67), (57, 70), (50, 76), (41, 74)), ((41, 74), (32, 72), (29, 62), (33, 54))]:
    MASK += cubic(*seg)


def in_poly(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def in_rrect(x, y, r=28, w=128):
    if x < 0 or y < 0 or x > w or y > w:
        return False
    cx = min(max(x, r), w - r)
    cy = min(max(y, r), w - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_ellipse(x, y, cx, cy, rx, ry, deg):
    a = math.radians(-deg)
    dx, dy = x - cx, y - cy
    u = dx * math.cos(a) - dy * math.sin(a)
    v = dx * math.sin(a) + dy * math.cos(a)
    return (u / rx) ** 2 + (v / ry) ** 2 <= 1


def hexrgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def lerp(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


BG0, BG1 = hexrgb('#5b86ff'), hexrgb('#2f45d6')
MK0, MK1 = hexrgb('#3a5cf0'), hexrgb('#2a3fc9')
WHITE = (255, 255, 255)


def sample(x, y):
    if not in_rrect(x, y):
        return None
    if in_ellipse(x, y, 49, 60, 8.5, 5.5, -8) or in_ellipse(x, y, 79, 60, 8.5, 5.5, 8):
        return WHITE
    if in_poly(x, y, MASK):
        return lerp(MK0, MK1, min(1, max(0, (y - 44) / 32)))
    if in_poly(x, y, SHIELD):
        return WHITE
    return lerp(BG0, BG1, (x + y) / 256)


def render(n):
    ss = 6 if n <= 32 else 4
    scale = 128 / n
    rows = []
    for py in range(n):
        row = bytearray([0])
        for px in range(n):
            r = g = b = a = 0.0
            for sy in range(ss):
                for sx in range(ss):
                    c = sample((px + (sx + 0.5) / ss) * scale, (py + (sy + 0.5) / ss) * scale)
                    if c:
                        r += c[0]; g += c[1]; b += c[2]; a += 1
            cnt = ss * ss
            if a:
                row += bytes([round(r / a), round(g / a), round(b / a), round(255 * a / cnt)])
            else:
                row += bytes([0, 0, 0, 0])
        rows.append(bytes(row))
    raw = b''.join(rows)

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)

    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else "icons"
    for n in (16, 32, 48, 128):
        with open(f'{out}/icon-{n}.png', 'wb') as f:
            f.write(render(n))
        print('wrote', n)
