"""Compares direct and proxied screenshots from run.cjs: share of pixels that differ noticeably.

    python3 spikes/review-proxy/diff.py <out-dir>
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageChops

out = Path(sys.argv[1])
results = json.loads((out / "results.json").read_text())
for r in results:
    name = r["site"].split("//")[1].strip("/")
    a, b = out / f"{name}-direct.png", out / f"{name}-proxied.png"
    if not (a.exists() and b.exists()):
        r["diffPct"] = None
        continue
    ia, ib = Image.open(a).convert("RGB"), Image.open(b).convert("RGB")
    w, h = min(ia.width, ib.width), min(ia.height, ib.height)
    diff = ImageChops.difference(ia.crop((0, 0, w, h)), ib.crop((0, 0, w, h))).convert("L")
    changed = sum(diff.histogram()[41:])  # pixels whose difference exceeds 40
    r["diffPct"] = round(100 * changed / (w * h), 1)
(out / "results.json").write_text(json.dumps(results, indent=2))
for r in results:
    print(f"{r['site']:<30} ready={bool(r.get('ready'))!s:<5} diff={r.get('diffPct')}% "
          f"errors direct/proxied={r.get('directErrors')}/{r.get('proxiedErrors')} "
          f"nav={r.get('navigationStayedProxied')} failedReq={r.get('failedRequests')}")
