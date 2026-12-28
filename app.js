(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var state = { city: null, graph: null, from: null, to: null, db: null, mem: {} };

  /* ---------- piccoli helper ---------- */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "class") el.className = attrs[k];
      else if (k === "text") el.textContent = attrs[k];
      else if (k === "style") el.setAttribute("style", attrs[k]);
      else el.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null) continue;
      el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return el;
  }
  function show(id, on) { $(id).hidden = !on; }
  function setMsg(id, text, isError) {
    var el = $(id);
    el.textContent = text || "";
    el.classList.toggle("error", !!isError);
  }
  function textOn(hex) {
    var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 160 ? "#14213d" : "#ffffff";
  }
  function chip(lineId) {
    var line = state.graph.lineInfo[lineId];
    return h("span", { class: "chip", text: lineId, style: "background:" + line.color + ";color:" + textOn(line.color) });
  }
  function fmtTimeShort(min) {
    if (min < 60) return min + " min";
    var mm = min % 60;
    return Math.floor(min / 60) + "h " + (mm < 10 ? "0" : "") + mm + "m";
  }
  function fmtTime(min) {
    if (min < 60) return min + " min";
    var hh = Math.floor(min / 60), mm = min % 60;
    return hh + " h " + (mm < 10 ? "0" : "") + mm + " min";
  }

  /* ---------- archivio locale (IndexedDB) ---------- */
  function openDB() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error("no idb"));
      var r = indexedDB.open("metro-app", 1);
      r.onupgradeneeded = function () {
        var db = r.result;
        db.createObjectStore("cities", { keyPath: "id" });
        db.createObjectStore("meta");
      };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }
  function dbReq(store, mode, fn) {
    return new Promise(function (resolve, reject) {
      var t = state.db.transaction(store, mode);
      var req = fn(t.objectStore(store));
      t.oncomplete = function () { resolve(req ? req.result : undefined); };
      t.onerror = t.onabort = function () { reject(t.error); };
    });
  }
  var store = {
    getCity: function (id) {
      if (!state.db) return Promise.resolve(state.mem["c:" + id] || null);
      return dbReq("cities", "readonly", function (s) { return s.get(id); }).then(function (v) { return v || null; });
    },
    putCity: function (city) {
      if (!state.db) { state.mem["c:" + city.id] = city; return Promise.resolve(); }
      return dbReq("cities", "readwrite", function (s) { return s.put(city); });
    },
    delCity: function (id) {
      if (!state.db) { delete state.mem["c:" + id]; return Promise.resolve(); }
      return dbReq("cities", "readwrite", function (s) { return s.delete(id); });
    },
    listCities: function () {
      if (!state.db) {
        return Promise.resolve(Object.keys(state.mem).filter(function (k) { return k.indexOf("c:") === 0; }).map(function (k) { return state.mem[k]; }));
      }
      return dbReq("cities", "readonly", function (s) { return s.getAll(); }).then(function (v) { return v || []; });
    },
    getMeta: function (k) {
      if (!state.db) return Promise.resolve(state.mem["m:" + k]);
      return dbReq("meta", "readonly", function (s) { return s.get(k); });
    },
    setMeta: function (k, v) {
      if (!state.db) { state.mem["m:" + k] = v; return Promise.resolve(); }
      return dbReq("meta", "readwrite", function (s) { return s.put(v, k); });
    }
  };

  /* ---------- scelta e download città ---------- */
  function fetchJSON(url) {
    return fetch(url, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }

  function showCityPicker() {
    show("#view-search", false);
    show("#view-cities", true);
    setMsg("#cities-msg", "");
    var list = $("#cities-list");
    list.textContent = "";
    Promise.all([
      store.listCities(),
      fetchJSON("data/index.json").catch(function () { return null; })
    ]).then(function (res) {
      var local = res[0], remote = res[1];
      var downloaded = {};
      local.forEach(function (c) { downloaded[c.id] = c; });
      var entries = remote ? remote.cities.slice() : [];
      local.forEach(function (c) {
        if (!entries.some(function (e) { return e.id === c.id; })) {
          entries.push({ id: c.id, name: c.name, country: "", lines: c.lines.length, stations: Object.keys(c.stations).length });
        }
      });
      if (!remote) {
        setMsg("#cities-msg", local.length
          ? "Sei offline: puoi usare le città già scaricate."
          : "Per scaricare una città serve la connessione a internet.", !local.length);
      }
      entries.forEach(function (c) { list.appendChild(cityRow(c, downloaded[c.id])); });
      if (!entries.length && remote) setMsg("#cities-msg", "Nessuna città disponibile.", true);
    });
  }

  function cityRow(c, local) {
    var meta = (c.country ? c.country + " · " : "") + c.stations + " fermate · " + c.lines + " linee";
    var actions = h("div", { class: "actions" });
    if (local) {
      var use = h("button", { class: "btn solid", type: "button", text: "Usa" });
      use.addEventListener("click", function () { useCity(c.id); });
      var del = h("button", { class: "btn danger", type: "button", text: "Elimina", "aria-label": "Elimina " + c.name });
      del.addEventListener("click", function () {
        store.delCity(c.id).then(function () {
          if (state.city && state.city.id === c.id) { state.city = null; state.graph = null; store.setMeta("current", null); show("#top-actions", false); }
          showCityPicker();
        });
      });
      actions.appendChild(use);
      actions.appendChild(del);
    } else {
      var dl = h("button", { class: "btn solid", type: "button", text: "Scarica" });
      dl.addEventListener("click", function () {
        dl.disabled = true;
        dl.textContent = "Scarico…";
        setMsg("#cities-msg", "");
        fetchJSON(c.file).then(function (city) {
          return store.putCity(city).then(function () { return useCity(city.id); });
        }).catch(function () {
          dl.disabled = false;
          dl.textContent = "Scarica";
          setMsg("#cities-msg", "Download non riuscito. Controlla la connessione e riprova.", true);
        });
      });
      actions.appendChild(dl);
    }
    return h("li", null, h("div", { class: "info" }, h("div", { class: "name", text: c.name }), h("div", { class: "meta", text: meta })), actions);
  }

  function useCity(id) {
    return store.getCity(id).then(function (city) {
      if (!city) return showCityPicker();
      state.city = city;
      state.graph = MetroRouter.buildGraph(city);
      state.from = state.to = null;
      $("#from").value = "";
      $("#to").value = "";
      show("#result", false);
      setMsg("#search-msg", "");
      updateOk();
      $("#btn-city").textContent = city.name;
      show("#top-actions", true);
      show("#view-cities", false);
      show("#view-search", true);
      checkUpdate();
      return store.setMeta("current", id);
    });
  }

  /* Se online e ci sono dati più nuovi della città scaricata, li aggiorna da soli. */
  function checkUpdate() {
    var cur = state.city;
    if (!cur) return;
    fetchJSON("data/index.json").then(function (idx) {
      var e = idx.cities.filter(function (c) { return c.id === cur.id; })[0];
      if (!e || (e.version || 0) <= (cur.version || 0)) return;
      return fetchJSON(e.file).then(function (city) {
        return store.putCity(city).then(function () {
          if (!state.city || state.city.id !== city.id) return;
          state.city = city;
          state.graph = MetroRouter.buildGraph(city);
          state.from = state.to = null;
          $("#from").value = "";
          $("#to").value = "";
          show("#result", false);
          updateOk();
          setMsg("#search-msg", "Dati di " + city.name + " aggiornati alla versione più recente.");
        });
      });
    }).catch(function () { /* offline: va bene così */ });
  }

  /* ---------- autocompletamento ---------- */
  function setupAutocomplete(inputId, listId, key) {
    var input = $(inputId), list = $(listId);
    var items = [], active = -1, pressing = false;

    function close() { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; }
    function choose(item) {
      input.value = item.name;
      state[key] = item.id;
      state.pickedAt = Date.now();
      close();
      updateOk();
      if (key === "from" && !state.to) $("#to").focus();
    }
    function paint() {
      list.textContent = "";
      items.forEach(function (it, i) {
        var chips = h("span", { class: "chips" });
        it.lines.forEach(function (l) { chips.appendChild(chip(l)); });
        var li = h("li", { role: "option", "aria-selected": i === active ? "true" : "false" }, h("span", { text: it.name }), chips);
        // Si sceglie al "click" (a tocco finito), NON al primo contatto: se il menu sparisse subito,
        // il tocco "cadrebbe" sul pulsante OK sotto e il percorso partirebbe da solo.
        li.addEventListener("pointerdown", function (ev) {
          ev.preventDefault();               // l'input non perde il focus
          pressing = true;
          setTimeout(function () { pressing = false; }, 700);
        });
        li.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
        li.addEventListener("click", function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          pressing = false;
          choose(it);
        });
        list.appendChild(li);
      });
      list.hidden = !items.length;
      input.setAttribute("aria-expanded", items.length ? "true" : "false");
    }
    function update() {
      state[key] = null;
      show("#result", false);
      var q = input.value;
      items = state.graph ? MetroRouter.searchStations(state.graph, q, 7) : [];
      if (items.length && MetroRouter.normalize(items[0].name) === MetroRouter.normalize(q)) state[key] = items[0].id;
      active = -1;
      paint();
      updateOk();
    }
    input.addEventListener("input", update);
    input.addEventListener("focus", function () { if (input.value) update(); });
    input.addEventListener("blur", function () { setTimeout(function () { if (!pressing) close(); }, 150); });
    input.addEventListener("keydown", function (ev) {
      // Invio non calcola mai il percorso: sceglie il suggerimento (se aperto) oppure chiude la tastiera.
      if (ev.key === "Enter") {
        ev.preventDefault();
        if (!list.hidden && items.length) choose(items[active >= 0 ? active : 0]);
        else input.blur();
        return;
      }
      if (list.hidden) return;
      if (ev.key === "ArrowDown") { active = Math.min(active + 1, items.length - 1); paint(); ev.preventDefault(); }
      else if (ev.key === "ArrowUp") { active = Math.max(active - 1, 0); paint(); ev.preventDefault(); }
      else if (ev.key === "Enter" && active >= 0) { choose(items[active]); ev.preventDefault(); }
      else if (ev.key === "Escape") close();
    });
  }

  function updateOk() {
    $("#ok").disabled = !(state.from && state.to);
  }

  /* ---------- calcolo e risultato ---------- */
  function names(ids) { return ids.map(function (i) { return state.city.stations[i]; }); }

  var ALT_LABEL = { fast: "Più veloce", few: "Meno cambi" };

  function renderResults(list) {
    var box = $("#result");
    box.textContent = "";
    var detail = h("div", { class: "detail" });
    if (list.length > 1) {
      var alts = h("div", { class: "alts", role: "group", "aria-label": "Scegli il percorso" });
      list.forEach(function (it, i) {
        var r = it.route;
        var b = h("button", { type: "button", class: "alt", "aria-pressed": i === 0 ? "true" : "false" },
          h("span", { class: "alt-name", text: ALT_LABEL[it.kind] }),
          h("span", { class: "alt-meta", text: fmtTime(r.minutes) + " · " + r.changes + (r.changes === 1 ? " cambio" : " cambi") }));
        b.addEventListener("click", function () {
          Array.prototype.forEach.call(alts.children, function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
          detail.textContent = "";
          renderRoute(r, detail);
        });
        alts.appendChild(b);
      });
      box.appendChild(alts);
    }
    box.appendChild(detail);
    renderRoute(list[0].route, detail);
    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderRoute(r, box) {
    var sum = h("div", { class: "summary" },
      stat(String(r.stops), r.stops === 1 ? "fermata" : "fermate"),
      stat(fmtTimeShort(r.minutes), "tempo previsto"),
      stat(String(r.changes), r.changes === 1 ? "cambio" : "cambi"));
    box.appendChild(sum);

    r.legs.forEach(function (leg, i) {
      var first = state.city.stations[leg.stops[0]];
      var last = state.city.stations[leg.stops[leg.stops.length - 1]];

      if (leg.walk) {
        box.appendChild(h("div", { class: "change" }, "Cambio a piedi: ", h("b", { text: first + " → " + last }), " · circa " + leg.minutes + " min"));
        return;
      }
      var line = state.graph.lineInfo[leg.line];
      var dir = names(leg.directions).join(" / ");

      if (i > 0 && !r.legs[i - 1].walk) {
        box.appendChild(h("div", { class: "change" }, "Cambio a ", h("b", { text: first })));
      }

      var take = h("div", { class: "take" }, "Prendi ", chip(leg.line), dir ? h("span", { text: "direzione " + dir }) : null);
      var ol = h("ol");
      names(leg.stops).forEach(function (n, k) {
        if (k === 0) return;
        ol.appendChild(h("li", { text: n }));
      });
      // una riga sola: "A → B" a sinistra, "N fermate ▾" a destra (si tocca per vedere l'elenco)
      var summary = h("summary", null,
        h("span", { class: "route", text: first + " → " + last }),
        h("span", { class: "count", text: leg.nStops + (leg.nStops === 1 ? " fermata" : " fermate") }));
      var details = h("details", null, summary, ol);
      box.appendChild(h("div", { class: "leg", style: "border-left-color:" + line.color }, take, details));
    });
  }
  function stat(n, l) {
    return h("div", { class: "stat" }, h("div", { class: "n", text: n }), h("div", { class: "l", text: l }));
  }

  /* Il percorso si calcola SOLO premendo il pulsante OK. */
  function onOk() {
    if (!state.from || !state.to) return;
    // protezione: ignora i tocchi arrivati subito dopo la scelta di un suggerimento
    if (Date.now() - (state.pickedAt || 0) < 500) return;
    if (state.from === state.to) {
      setMsg("#search-msg", "Partenza e arrivo sono la stessa fermata.", true);
      show("#result", false);
      return;
    }
    var res = MetroRouter.findRoutes(state.graph, state.from, state.to);
    if (!res.ok) {
      setMsg("#search-msg", "Non ho trovato un percorso tra queste due fermate.", true);
      show("#result", false);
      return;
    }
    setMsg("#search-msg", "");
    renderResults(res.routes);
  }

  /* Pulsante "casa": azzera tutto e torna alla ricerca vuota. */
  function goHome() {
    if (!state.graph) return showCityPicker();
    state.from = state.to = null;
    $("#from").value = "";
    $("#to").value = "";
    ["#from-list", "#to-list"].forEach(function (id) { $(id).hidden = true; $(id).textContent = ""; });
    show("#result", false);
    $("#result").textContent = "";
    setMsg("#search-msg", "");
    updateOk();
    show("#view-cities", false);
    show("#view-search", true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function swap() {
    var a = $("#from"), b = $("#to");
    var tv = a.value; a.value = b.value; b.value = tv;
    var ts = state.from; state.from = state.to; state.to = ts;
    show("#result", false);
    updateOk();
  }

  /* ---------- avvio ---------- */
  var APP_VERSION = "11"; // tenerla uguale al numero in sw.js (metro-app-vN)

  function start() {
    $("#ver").textContent = APP_VERSION;
    if ("serviceWorker" in navigator) {
      try { navigator.serviceWorker.register("sw.js").catch(function () {}); } catch (e) { /* ignora */ }
    }
    setupAutocomplete("#from", "#from-list", "from");
    setupAutocomplete("#to", "#to-list", "to");
    $("#form").addEventListener("submit", function (ev) { ev.preventDefault(); });
    $("#ok").addEventListener("click", onOk);
    $("#swap").addEventListener("click", swap);
    $("#btn-city").addEventListener("click", showCityPicker);
    $("#btn-home").addEventListener("click", goHome);

    openDB().catch(function () { return null; }).then(function (db) {
      state.db = db;
      return store.getMeta("current");
    }).then(function (id) {
      if (id) return useCity(id);
      showCityPicker();
    }).catch(function () { showCityPicker(); });
  }

  start();
})();
