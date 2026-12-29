/* Motore di calcolo percorso per le metropolitane.
   Funziona sia nel browser (window.MetroRouter) sia in Node (module.exports). */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MetroRouter = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function normalize(s) {
    return String(s)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* Costruisce il grafo: ogni "servizio" è una linea + una sua tratta (route).
     Cambiare servizio costa una penalità (anche sulla stessa linea, es. M1 a Pagano). */
  function buildGraph(city) {
    var interchange = typeof city.interchangeMinutes === "number" ? city.interchangeMinutes : 4;
    var adj = {};            // stationId -> [{to, service, line, minutes}]
    var stationLines = {};   // stationId -> Set(lineId)
    var lineInfo = {};
    var seen = {};

    city.lines.forEach(function (line) {
      lineInfo[line.id] = line;
      line.routes.forEach(function (route, ri) {
        var service = line.id + ":" + ri;
        route.forEach(function (sid, i) {
          (stationLines[sid] = stationLines[sid] || new Set()).add(line.id);
          if (i === route.length - 1) return;
          var a = route[i], b = route[i + 1];
          var m = (line.segments && line.segments[[a, b].sort().join("|")]) || line.minutesPerStop || 2;
          [[a, b], [b, a]].forEach(function (p) {
            var key = service + "|" + p[0] + "|" + p[1];
            if (seen[key]) return;
            seen[key] = true;
            (adj[p[0]] = adj[p[0]] || []).push({ to: p[1], service: service, line: line.id, minutes: m });
          });
        });
      });
    });
    // passaggi a piedi tra fermate diverse (es. Sforza-Policlinico M4 <-> Missori M3)
    (city.transfers || []).forEach(function (t) {
      [[t.a, t.b], [t.b, t.a]].forEach(function (p) {
        (adj[p[0]] = adj[p[0]] || []).push({ to: p[1], service: "walk", line: null, minutes: t.minutes });
      });
    });
    return { city: city, adj: adj, stationLines: stationLines, lineInfo: lineInfo, interchange: interchange };
  }

  function indexOfSeq(route, seq) {
    for (var i = 0; i + seq.length <= route.length; i++) {
      var ok = true;
      for (var j = 0; j < seq.length; j++) if (route[i + j] !== seq[j]) { ok = false; break; }
      if (ok) return i;
    }
    return -1;
  }

  /* Capolinea verso cui si viaggia, per una tratta (può essere più di uno sul tronco comune). */
  function directionsFor(graph, lineId, seq) {
    var line = graph.lineInfo[lineId];
    var out = [];
    var rev = seq.slice().reverse();
    line.routes.forEach(function (route) {
      var t = null;
      if (seq.length === 1) return;
      if (indexOfSeq(route, seq) !== -1) t = route[route.length - 1];
      else if (indexOfSeq(route, rev) !== -1) t = route[0];
      if (t && out.indexOf(t) === -1) out.push(t);
    });
    return out;
  }

  /* opts.changePenalty: peso extra (solo per la ricerca, non per il tempo mostrato) dato a ogni cambio.
     Con un valore molto alto il percorso trovato è quello con meno cambi possibili. */
  function findRoute(graph, from, to, opts) {
    var changePenalty = (opts && opts.changePenalty) || 0;
    if (from === to) return { ok: false, error: "same" };
    if (!graph.adj[from] || !graph.adj[to]) return { ok: false, error: "unknown" };

    var dist = {}, prev = {}, done = {};
    var startKey = from + "|-";
    dist[startKey] = 0;
    var open = [{ key: startKey, st: from, service: null, cost: 0 }];
    var best = null;

    while (open.length) {
      var bi = 0;
      for (var i = 1; i < open.length; i++) if (open[i].cost < open[bi].cost) bi = i;
      var cur = open.splice(bi, 1)[0];
      if (done[cur.key]) continue;
      done[cur.key] = true;
      if (cur.st === to) { best = cur; break; }

      var edges = graph.adj[cur.st] || [];
      for (var e = 0; e < edges.length; e++) {
        var ed = edges[e];
        // a parità di tempo vince il percorso con meno cambi (piccolo extra sul costo di ricerca)
        // il passaggio a piedi ha già il suo tempo: nessuna penalità aggiuntiva prima o dopo
        var extra = 0;
        if (cur.service !== null && cur.service !== ed.service && cur.service !== "walk") {
          // cambio tra due treni, oppure da un treno al passaggio a piedi
          if (ed.service === "walk") extra = changePenalty;
          else extra = graph.interchange + 0.01 + changePenalty;
        }
        var nc = cur.cost + ed.minutes + extra;
        var nk = ed.to + "|" + ed.service;
        if (dist[nk] === undefined || nc < dist[nk]) {
          dist[nk] = nc;
          prev[nk] = { key: cur.key, from: cur.st, edge: ed };
          open.push({ key: nk, st: ed.to, service: ed.service, cost: nc });
        }
      }
    }
    if (!best) return { ok: false, error: "unreachable" };

    // ricostruzione archi
    var edgesPath = [];
    var k = best.key;
    while (prev[k]) {
      edgesPath.unshift({ from: prev[k].from, to: prev[k].edge.to, service: prev[k].edge.service, line: prev[k].edge.line, minutes: prev[k].edge.minutes });
      k = prev[k].key;
    }

    // raggruppo in tratte per servizio
    var legs = [];
    edgesPath.forEach(function (ed) {
      var last = legs[legs.length - 1];
      if (last && last.service === ed.service) {
        last.stops.push(ed.to);
        last.minutes += ed.minutes;
      } else {
        legs.push({ service: ed.service, line: ed.line, stops: [ed.from, ed.to], minutes: ed.minutes });
      }
    });
    legs.forEach(function (leg) {
      leg.minutes = Math.max(1, Math.round(leg.minutes));
      leg.walk = leg.service === "walk";
      leg.nStops = leg.walk ? 0 : leg.stops.length - 1;
      leg.directions = leg.walk ? [] : directionsFor(graph, leg.line, leg.stops);
    });

    var stops = 0, minutes = 0, rides = 0;
    legs.forEach(function (l, i) {
      minutes += l.minutes;
      if (l.walk) return;
      stops += l.nStops;
      rides++;
      // cambio diretto tra due treni: tempo di interscambio
      if (i > 0 && !legs[i - 1].walk) minutes += graph.interchange;
    });
    return {
      ok: true,
      stops: stops,
      minutes: Math.max(1, Math.round(minutes)),
      changes: Math.max(0, rides - 1),
      legs: legs
    };
  }

  /* Restituisce il percorso più veloce e, se esiste, uno con meno cambi. */
  function findRoutes(graph, from, to) {
    var fast = findRoute(graph, from, to);
    if (!fast.ok) return fast;
    var out = [{ kind: "fast", route: fast }];
    var few = findRoute(graph, from, to, { changePenalty: 1000 });
    if (few.ok && few.changes < fast.changes) {
      // se "meno cambi" non è più lento (dopo l'arrotondamento) è migliore in tutto: lo mostro da solo
      if (few.minutes <= fast.minutes) out = [{ kind: "fast", route: few }];
      else out.push({ kind: "few", route: few });
    }
    return { ok: true, routes: out };
  }

  /* Ricerca con autocompletamento: prima chi inizia con il testo, poi parole, poi "contiene". */
  function searchStations(graph, query, limit) {
    var q = normalize(query);
    if (!q) return [];
    var res = [];
    var names = graph.city.stations;
    Object.keys(names).forEach(function (id) {
      var n = normalize(names[id]);
      var score = -1;
      if (n.indexOf(q) === 0) score = 0;
      else if (n.split(" ").some(function (w) { return w.indexOf(q) === 0; })) score = 1;
      else if (n.indexOf(q) !== -1) score = 2;
      if (score >= 0) {
        res.push({
          id: id,
          name: names[id],
          score: score,
          lines: Array.from(graph.stationLines[id] || []).sort()
        });
      }
    });
    res.sort(function (a, b) { return a.score - b.score || a.name.localeCompare(b.name); });
    return res.slice(0, limit || 8);
  }

  return { normalize: normalize, buildGraph: buildGraph, findRoute: findRoute, findRoutes: findRoutes, searchStations: searchStations };
});
