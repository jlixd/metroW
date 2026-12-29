#!/usr/bin/env python3
"""Aggiorna tutte le città elencate in tools/cities.json (usato dal workflow GitHub).
Ogni città è indipendente: se una fallisce, le altre vengono comunque aggiornate."""
import json, os, subprocess, sys, tempfile, urllib.request

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(root)
failed = []
for c in json.load(open("tools/cities.json"))["cities"]:
    cfg = json.load(open(c["config"], encoding="utf-8"))
    cid = cfg["id"]
    print("=== %s ===" % cid, flush=True)
    tmp = os.path.join(tempfile.gettempdir(), cid + ".zip")
    try:
        req = urllib.request.Request(c["url"], headers={"User-Agent": "metroW-updater"})
        with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
            while True:
                b = r.read(1 << 20)
                if not b:
                    break
                f.write(b)
        out = "data/%s.json" % cid
        cmd = [sys.executable, "tools/gtfs_to_city.py", tmp, "--config", c["config"], "--current", out, "--out", out]
        if subprocess.call(cmd) != 0:
            raise RuntimeError("conversione fallita")
    except Exception as e:
        print("ERRORE %s: %s" % (cid, e), flush=True)
        failed.append(cid)

# indice delle città: versioni e numeri letti dai file dati
idx = []
for c in json.load(open("tools/cities.json"))["cities"]:
    cfg = json.load(open(c["config"], encoding="utf-8"))
    p = "data/%s.json" % cfg["id"]
    if os.path.exists(p):
        d = json.load(open(p, encoding="utf-8"))
        idx.append({"id": d["id"], "name": d["name"], "country": cfg.get("country", ""), "file": p,
                    "version": d["version"], "lines": len(d["lines"]), "stations": len(d["stations"])})
json.dump({"cities": idx}, open("data/index.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
open("data/index.json", "a").write("\n")
if failed:
    print("Città non aggiornate: " + ", ".join(failed))
    sys.exit(1)
