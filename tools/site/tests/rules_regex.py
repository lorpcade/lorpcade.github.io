"""python3 tools/site/tests/rules_regex.py : the address pattern in firestore.rules must accept exactly what the games'
`ip_ok` (src/net/registry.rs) accepts: private ranges and Tailscale's 100.64.0.0/10, written as plain dotted quads."""
import re, pathlib, itertools, ipaddress, sys
rules = (pathlib.Path(__file__).resolve().parents[3] / "firestore.rules").read_text()
m = re.search(r"ip is string && ip\.matches\('([^']+)'\)", rules)
assert m, "address pattern not found in firestore.rules"
pat = re.compile(m.group(1).replace("\\\\", "\\"))

def ip_ok(s):  # the Rust rule: Ipv4Addr::is_private() or 100.64/10, from a plain dotted quad
    parts = s.split(".")
    if len(parts) != 4 or not all(p.isdigit() and str(int(p)) == p and int(p) < 256 for p in parts):
        return False
    a = ipaddress.IPv4Address(s)
    return a.is_private and not (a.is_loopback or a.is_link_local or s.startswith("0.") or s == "255.255.255.255" or ipaddress.IPv4Address(s) in ipaddress.IPv4Network("192.0.0.0/24") or a in ipaddress.IPv4Network("198.18.0.0/15") or a in ipaddress.IPv4Network("192.0.2.0/24") or a in ipaddress.IPv4Network("198.51.100.0/24") or a in ipaddress.IPv4Network("203.0.113.0/24")) or (parts[0] == "100" and 64 <= int(parts[1]) < 128)

# Rust's is_private is exactly 10/8, 172.16/12, 192.168/16: restate it plainly, as the reference
def rust_is_private(s):
    p = [int(x) for x in s.split(".")]
    return p[0] == 10 or (p[0] == 172 and 16 <= p[1] < 32) or (p[0] == 192 and p[1] == 168) or (p[0] == 100 and 64 <= p[1] < 128)

bad = []
vals = [0, 1, 9, 10, 11, 99, 100, 101, 127, 128, 168, 169, 172, 192, 199, 200, 249, 250, 255]
for a, b, c, d in itertools.product(vals, vals, [0, 1, 9, 10, 99, 100, 199, 200, 249, 250, 255], [0, 1, 254, 255]):
    s = f"{a}.{b}.{c}.{d}"
    if bool(pat.fullmatch(s)) != rust_is_private(s):
        bad.append(s)
for s in ["1.2.3", "1.2.3.4.5", "10.0.0.256", "10.0.0.01", "10.0.0.1 ", " 10.0.0.1", "10.0.0.1\n", "010.0.0.1", "10.0.0.-1", "10..0.1", "", "a.b.c.d", "10.0.0.1/8", "[::1]", "fd7a:115c:a1e0::1"]:
    if pat.fullmatch(s):
        bad.append(repr(s))
for s in ["10.0.0.1", "192.168.1.20", "172.16.0.1", "172.31.255.254", "100.64.0.1", "100.101.1.2", "100.127.255.254"]:
    if not pat.fullmatch(s):
        bad.append("should match: " + s)
if bad:
    print("MISMATCH", bad[:20]); sys.exit(1)
print("rules_regex.py: ok", len(vals) ** 2 * 44, "addresses compared")
