#!/usr/bin/env python3
"""Converte il feed GTFS (zip o cartella) nei dati di una città per metroW: solo la metropolitana.

Uso:
  python3 tools/gtfs_to_city.py GTFS.zip --config tools/city_milano.json \
      --current data/milano.json --out data/milano.json --index data/index.json

Cosa fa:
  1. prende le linee con route_type = 1 (metropolitana) e i loro viaggi;
  2. unisce le fermate di interscambio (toglie il suffisso " M1".." M5" dal nome);
  3. ricava i percorsi reali dei treni (solo quelli "massimi", non i capolinea intermedi);
  4. calcola il tempo mediano reale tra ogni coppia di fermate consecutive;
  5. controlla che il risultato abbia senso; se no esce con errore SENZA toccare i dati.
Solo libreria standard di Python 3.
"""
import argparse
import collections
import csv
import io
import json
import os
import re
import statistics
import sys
import unicodedata
import zipfile


def norm(s):
    s = unicodedata.normalize("NFD", str(s)).lower()
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def slug(s):
    return norm(s).replace(" ", "-")


STEM_RE = re.compile(r"\s+M[1-9]$", re.I)


def stem(name):
    """'LORETO M1' -> 'LORETO' (la stessa stazione serve più linee). Il suffisso si configura con stopNameStrip."""
    return STEM_RE.sub("", name.strip())


def pretty(name):
    """'ASSAGO MILANOFIORI NORD' -> 'Assago Milanofiori Nord'."""
    small = {"di", "del", "della", "de", "da", "e"}
    words = []
    for i, w in enumerate(stem(name).lower().split()):
        if w in ("fs", "fn", "m1", "m2", "m3", "m4", "m5"):
            words.append(w.upper())
        elif i > 0 and w in small:
            words.append(w)
        else:
            words.append(w[:1].upper() + w[1:])
    return " ".join(words)


class Source:
    """Legge i file di un GTFS da uno zip oppure da una cartella, in streaming."""

    def __init__(self, path):
        self.path = path
        self.zip = zipfile.ZipFile(path) if os.path.isfile(path) else None

    def rows(self, name):
        if self.zip:
            raw = self.zip.open(name)
        else:
            raw = open(os.path.join(self.path, name), "rb")
        with io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                yield row


def secs(t):
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def contains(seq, sub):
    n = len(sub)
    return any(seq[i:i + n] == sub for i in range(len(seq) - n + 1))


def convert(src, cfg, current, log):
    # 1) linee metro e relativi viaggi
    global STEM_RE
    STEM_RE = re.compile(cfg.get("stopNameStrip", r"\s+M[1-9]$"), re.I)
    wanted = cfg.get("routeIds")
    lines = {}
    for r in src.rows("routes.txt"):
        if (wanted is not None and r["route_id"] in wanted) or (wanted is None and r["route_type"] == "1"):
            lines[r["route_id"]] = r
    if not lines:
        raise SystemExit("ERRORE: nessuna linea di metropolitana (route_type=1) nel feed.")
    # più route_id possono formare una sola linea (es. Roma B e B1): si unificano con lines[...]["id"]
    lid_of = {rid: cfg.get("lines", {}).get(rid, {}).get("id", rid) for rid in lines}
    trips = {t["trip_id"]: lid_of[t["route_id"]] for t in src.rows("trips.txt") if t["route_id"] in lines}
    first_route = {}
    for rid in sorted(lines):
        first_route.setdefault(lid_of[rid], rid)
    log("linee metro: %s - viaggi: %d" % (", ".join(sorted(lines)), len(trips)))

    # 2) fermate -> stazioni (id stabile)
    stop_name = {s["stop_id"]: s["stop_name"] for s in src.rows("stops.txt")}
    cur_names = dict(current.get("stations", {})) if current else {}
    by_norm = {norm(v): k for k, v in cur_names.items()}
    aliases = cfg.get("aliases", {})
    stations = {}          # id -> nome
    new_stations = []

    def station_of(stop_id):
        name = stop_name.get(stop_id, stop_id)
        key = norm(stem(name))
        sid = aliases.get(key) or by_norm.get(key)
        if sid is None:
            sid = slug(stem(name))
            if sid not in cur_names and sid not in stations:
                new_stations.append(sid)
        shown = stem(name) if cfg.get("keepCase") else pretty(name)
        stations[sid] = cfg.get("displayNames", {}).get(sid) or cur_names.get(sid) or shown
        return sid

    cache = {}

    def st(stop_id):
        if stop_id not in cache:
            cache[stop_id] = station_of(stop_id)
        return cache[stop_id]

    # 3) orari dei soli viaggi metro (lettura in streaming: il file è molto grande)
    rows = collections.defaultdict(list)
    for r in src.rows("stop_times.txt"):
        if r["trip_id"] in trips:
            rows[r["trip_id"]].append((int(r["stop_sequence"]), st(r["stop_id"]), secs(r["arrival_time"]), secs(r["departure_time"])))

    patterns = collections.defaultdict(collections.Counter)   # linea -> {percorso: viaggi}
    seg = collections.defaultdict(lambda: collections.defaultdict(list))  # linea -> {chiave: [secondi]}
    for tid, lst in rows.items():
        lst.sort()
        ln = trips[tid]
        ids = [x[1] for x in lst]
        # niente doppioni consecutivi
        keep = [i for i in range(len(ids)) if i == 0 or ids[i] != ids[i - 1]]
        ids2 = [ids[i] for i in keep]
        if len(ids2) < 2:
            continue
        canon = min(tuple(ids2), tuple(reversed(ids2)))
        patterns[ln][canon] += 1
        for a, b in zip(lst, lst[1:]):
            if a[1] == b[1]:
                continue
            sec = b[2] - a[3]
            if sec > 0:
                key = "|".join(sorted((a[1], b[1])))
                seg[ln][key].append(sec)

    # 4) percorsi "massimi": niente tratte che sono solo un pezzo di un altro percorso
    out_lines = []
    for ln in sorted(set(lid_of.values()), key=lambda x: (len(x), x)):
        pats = patterns[ln]
        total = sum(pats.values())
        minimum = max(3, int(total * cfg.get("minRoutesShare", 0.02)))
        cand = [p for p, c in pats.items() if c >= minimum]
        maximal = []
        for p in cand:
            lp = list(p)
            if any(q != p and (contains(list(q), lp) or contains(list(reversed(q)), lp)) for q in cand):
                continue
            maximal.append(lp)
        maximal.sort(key=lambda p: (-len(p), p))
        dropped = [(len(p), c) for p, c in pats.items() if c < minimum]
        if dropped:
            log("  %s: scartati %d percorsi rari (viaggi: %s)" % (ln, len(dropped), sorted(set(c for _, c in dropped))))
        # combinazioni di rami che oggi non hanno corse ma esistono come binari (es. Assago-Gessate)
        for ex in cfg.get("extraRoutes", []):
            if ex["line"] != ln:
                continue
            ra = next((p for p in maximal if p[0] == ex["from"] or p[-1] == ex["from"]), None)
            rb = next((p for p in maximal if p[0] == ex["to"] or p[-1] == ex["to"]), None)
            if not ra or not rb:
                log("  %s: extraRoute %s-%s ignorata (capolinea non trovato)" % (ln, ex["from"], ex["to"]))
                continue
            ra = ra if ra[0] == ex["from"] else ra[::-1]
            rb = rb if rb[-1] == ex["to"] else rb[::-1]
            join = next((s for s in ra if s in rb), None)
            spliced = ra[:ra.index(join)] + rb[rb.index(join):]
            if not any(set(spliced) == set(p) for p in maximal):
                maximal.append(spliced)
                log("  %s: aggiunta combinazione %s-%s (giunzione a %s)" % (ln, ex["from"], ex["to"], join))
        used = set(s for p in maximal for s in p)
        segments = {}
        for key, vals in sorted(seg[ln].items()):
            a, b = key.split("|")
            if a in used and b in used:
                segments[key] = round(statistics.median(vals) / 60.0, 2)
        rid0 = first_route[ln]
        lcfg = cfg.get("lines", {}).get(rid0, {})
        lid = ln
        # tratte senza nessun tempo positivo nel feed (orari uguali): 1 minuto, segnalato
        missing = 0
        for p_ in maximal:
            for a_, b_ in zip(p_, p_[1:]):
                k_ = "|".join(sorted((a_, b_)))
                if k_ not in segments:
                    segments[k_] = 1.0
                    missing += 1
        if missing:
            log("  %s: %d tratte senza tempo nel feed, stimate 1 minuto" % (ln, missing))
        prev = next((x for x in (current or {}).get("lines", []) if x["id"] == lid), None)
        color = lcfg.get("color") or (prev["color"] if prev else "#" + (lines[rid0].get("route_color") or "666666"))
        out_lines.append({"id": lid, "color": color, "minutesPerStop": 2, "segments": segments, "routes": maximal})

    used_all = set(s for l in out_lines for p in l["routes"] for s in p)
    good = []
    for t in cfg.get("transfers", []):
        if t["a"] in used_all and t["b"] in used_all:
            good.append(t)
        else:
            log("ATTENZIONE: passaggio a piedi ignorato (fermata non trovata): %s" % t)
    city = {
        "id": cfg["id"],
        "name": cfg["name"],
        "interchangeMinutes": cfg.get("interchangeMinutes", 4),
        "stations": {k: v for k, v in stations.items() if k in used_all},
        "transfers": good,
        "lines": out_lines,
    }
    return city, new_stations


CFG = {}


def check(city, current):
    """Controlli di sanità. Restituisce l'elenco dei problemi (vuoto = tutto bene)."""
    problems = []
    if len(city["stations"]) < CFG.get("minStations", 40):
        problems.append("troppe poche stazioni: %d" % len(city["stations"]))
    prev = {l["id"]: l for l in (current or {}).get("lines", [])}
    for l in city["lines"]:
        n = len(set(s for p in l["routes"] for s in p))
        if n < CFG.get("minLineStations", 5):
            problems.append("linea %s con solo %d fermate" % (l["id"], n))
        if l["id"] in prev:
            pn = len(set(s for p in prev[l["id"]]["routes"] for s in p))
            if n < pn * 0.7 or n > pn * 1.3:
                problems.append("linea %s: fermate %d contro %d nei dati attuali (cambio troppo grande)" % (l["id"], n, pn))
        for p in l["routes"]:
            for a, b in zip(p, p[1:]):
                m = l["segments"].get("|".join(sorted((a, b))))
                if m is None:
                    problems.append("linea %s: manca il tempo tra %s e %s" % (l["id"], a, b))
                elif not (0.3 <= m <= 15):
                    problems.append("linea %s: tempo strano %.1f min tra %s e %s" % (l["id"], m, a, b))
    for t in city["transfers"]:
        if t["a"] not in city["stations"] or t["b"] not in city["stations"]:
            problems.append("passaggio a piedi verso una fermata che non esiste: %s" % t)
    return problems[:40]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("gtfs")
    ap.add_argument("--config", required=True)
    ap.add_argument("--current")
    ap.add_argument("--out", required=True)
    ap.add_argument("--index")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    cfg = json.load(open(a.config, encoding="utf-8"))
    CFG.update(cfg)
    current = json.load(open(a.current, encoding="utf-8")) if a.current and os.path.exists(a.current) else None
    log = lambda s: print(s, flush=True)

    city, new_stations = convert(Source(a.gtfs), cfg, current, log)
    for sid in new_stations:
        log("ATTENZIONE: nuova stazione %s (%s)" % (sid, city["stations"].get(sid)))
    problems = check(city, current)
    if problems:
        log("CONTROLLI FALLITI, dati NON aggiornati:")
        for p in problems:
            log("  - " + p)
        sys.exit(2)

    # versione: sale solo se i dati sono davvero cambiati
    def body(c):
        return json.dumps({k: v for k, v in c.items() if k not in ("version", "note")}, sort_keys=True, ensure_ascii=False)

    if current and body(current) == body(city):
        log("Nessuna modifica rispetto ai dati attuali: versione %s invariata." % current.get("version"))
        return
    city["version"] = (current.get("version", 0) if current else 0) + 1
    city["note"] = "Dati generati dal feed GTFS ufficiale con tools/gtfs_to_city.py (solo metropolitana)."
    order = ["id", "name", "version", "note", "interchangeMinutes", "stations", "transfers", "lines"]
    city = {k: city[k] for k in order}
    log("Fermate: %d - linee: %d - versione %d" % (len(city["stations"]), len(city["lines"]), city["version"]))
    if a.dry_run:
        log("(prova: non scrivo nulla)")
        return
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(city, f, ensure_ascii=False, indent=1)
        f.write("\n")
    if a.index:
        idx = {"cities": [{"id": city["id"], "name": city["name"], "country": cfg.get("country", ""), "file": "data/%s.json" % city["id"],
                           "version": city["version"], "lines": len(city["lines"]), "stations": len(city["stations"])}]}
        with open(a.index, "w", encoding="utf-8") as f:
            json.dump(idx, f, ensure_ascii=False, indent=2)
            f.write("\n")
    log("Scritto " + a.out)


if __name__ == "__main__":
    main()
