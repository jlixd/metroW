#!/usr/bin/env python3
"""Scarica un feed GTFS e scrive un riassunto leggibile (reports/<id>.md): serve a capire
come è descritta la metro di una città senza dover caricare file enormi.
Uso: explore_feed.py ID URL"""
import collections, csv, io, os, sys, urllib.request, zipfile, tempfile

cid, url = sys.argv[1], sys.argv[2]
out = ["# Feed %s\n\nURL: %s\n" % (cid, url)]
tmp = os.path.join(tempfile.gettempdir(), cid + ".zip")
try:
    req = urllib.request.Request(url, headers={"User-Agent": "metroW-explorer"})
    with urllib.request.urlopen(req, timeout=180) as r, open(tmp, "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
    z = zipfile.ZipFile(tmp)
except Exception as e:
    out.append("ERRORE download/apertura: %r\n" % e)
    open("reports/%s.md" % cid, "w").write("\n".join(out))
    sys.exit(0)

def rows(name):
    cands = [n for n in z.namelist() if n.split("/")[-1] == name]
    if not cands:
        return iter(())
    return csv.DictReader(io.TextIOWrapper(z.open(cands[0]), encoding="utf-8-sig", newline=""))

out.append("File nello zip: " + ", ".join("%s (%d KB)" % (i.filename, i.file_size // 1024) for i in z.infolist()) + "\n")
for n in ("agency.txt", "feed_info.txt"):
    out.append("## %s\n" % n)
    for r in rows(n):
        out.append(str(dict(r)))
    out.append("")

routes = list(rows("routes.txt"))
out.append("## Tipi di route\n")
out.append(str(collections.Counter(r.get("route_type") for r in routes)) + "\n")

def is_cand(r):
    t = r.get("route_type", "")
    txt = (r.get("route_long_name", "") + " " + r.get("route_short_name", "") + " " + r.get("route_desc", "")).lower()
    return t in ("1", "400", "401", "402", "403", "404", "12") or "metro" in txt

small_types = [r for r in routes if r.get("route_type") in ("0", "2")]
cand = [r for r in routes if is_cand(r) and r.get("route_type") not in ("3", "200")]
if len(small_types) <= 12:
    cand += [r for r in small_types if r not in cand]
out.append("## Linee candidate metro (%d)\n" % len(cand))
for r in cand[:60]:
    out.append(str({k: r.get(k) for k in ("route_id", "agency_id", "route_short_name", "route_long_name", "route_type", "route_color")}))
out.append("")
ids = {r["route_id"] for r in cand[:60]}
out.append("## Altre linee non-bus (tram/treno ecc.)\n")
for r in routes:
    if r.get("route_type") in ("0", "2", "5", "7", "11") and r["route_id"] not in ids:
        out.append(str({k: r.get(k) for k in ("route_id", "route_short_name", "route_long_name", "route_type")}))
out.append("")

if ids:
    trips = {t["trip_id"]: t["route_id"] for t in rows("trips.txt") if t["route_id"] in ids}
    stops = {s["stop_id"]: s["stop_name"] for s in rows("stops.txt")}
    seqs = collections.defaultdict(list)
    for r in rows("stop_times.txt"):
        if r["trip_id"] in trips:
            seqs[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], r["arrival_time"], r["departure_time"]))
    pat = collections.defaultdict(collections.Counter)
    sample = {}
    for t, l in seqs.items():
        l.sort()
        k = tuple(x[1] for x in l)
        pat[trips[t]][k] += 1
        sample[k] = l
    out.append("## Percorsi per linea\n")
    for rid in sorted(pat):
        out.append("### %s (%d viaggi)\n" % (rid, sum(pat[rid].values())))
        for k, c in pat[rid].most_common(6):
            out.append("- %d viaggi, %d fermate: %s" % (c, len(k), " > ".join(stops.get(s, s) for s in k)))
        k = pat[rid].most_common(1)[0][0]
        out.append("\nOrari di esempio del percorso più frequente:\n")
        for x in sample[k]:
            out.append("  %s %s %s %s" % (x[0], stops.get(x[1], x[1]), x[2], x[3]))
        out.append("")
    out.append("## Tutti i nomi di fermata per linea (per capire gli interscambi)\n")
    names = collections.defaultdict(set)
    for rid in pat:
        for k in pat[rid]:
            for sid in k:
                names[rid].add(stops.get(sid, sid))
    rshort = {r["route_id"]: r.get("route_short_name") or r["route_id"] for r in routes}
    for rid in sorted(names):
        out.append("### %s (%s): %d nomi\n" % (rid, rshort.get(rid), len(names[rid])))
        out.append(" | ".join(sorted(names[rid])))
        out.append("")
open("reports/%s.md" % cid, "w").write("\n".join(out))
print("ok", cid)
