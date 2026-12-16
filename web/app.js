"use strict";

/* ---------- teksten (alles op één plek, zodat Engels later makkelijk toe te voegen is) ---------- */
const NL = {
  saving: "Opslaan…", saved: "Opgeslagen ✓", saveFailed: "⚠ Opslaan mislukt – wordt opnieuw geprobeerd",
  pickStation: "Kies eerst je station rechtsboven.",
  newForm: "Nieuw formulier", forMyStation: "Wacht op jouw station", allForms: "Alle formulieren",
  nothingWaiting: "Niets wat op jouw station wacht.", search: "Zoek op deal, volgnummer, kuip of week…",
  showDone: "Toon afgeronde formulieren", exportAll: "Alles exporteren naar Excel",
  deal: "Deal nummer", volgnr: "Volgnummer", week: "Productieweek", kuip: "Code van de kuip",
  create: "Aanmaken", cancel: "Annuleren",
  name: "Naam", time: "Tijd (min)", notes: "Opmerkingen", now: "Nu",
  finish: "Afronden en doorgeven", finishLast: "Afronden", edit: "Wijzigen",
  done: "Klaar", station: "Station", choose: "– kies –",
  print: "Afdrukken / PDF", exportOne: "Exporteer naar Excel", back: "← Terug",
  addName: "Naam toevoegen", remove: "Verwijderen",
  handedOver: (n) => `Doorgegeven aan station ${n}`, allDone: "Formulier is klaar",
  notComplete: "Nog niet compleet:", finishedAt: "Afgerond op",
};
const t = (k, ...a) => (typeof NL[k] === "function" ? NL[k](...a) : NL[k]);

/* ---------- helpers ---------- */
const $ = (sel, el = document) => el.querySelector(sel);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
async function api(path, opts = {}) {
  const res = await fetch("/api/" + path, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.fout || res.statusText), { status: res.status });
  return data;
}
function toast(msg, err = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.className = "toast show" + (err ? " err" : "");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.className = "toast"), err ? 6000 : 2500);
}
const nowLocal = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
// Datum/tijd altijd als "dd-mm-jjjj, uu:mm" (24-uurs), onafhankelijk van de taal van de browser.
const fmtDT = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(iso || "");
  return m ? `${m[3]}-${m[2]}-${m[1]}, ${m[4]}:${m[5]}` : "";
};
// Cijfers typen -> automatisch "dd-mm-jjjj, uu:mm"
const maskDT = (raw) => {
  const d = raw.replace(/\D/g, "").slice(0, 12);
  let out = d.slice(0, 2);
  if (d.length > 2) out += "-" + d.slice(2, 4);
  if (d.length > 4) out += "-" + d.slice(4, 8);
  if (d.length > 8) out += ", " + d.slice(8, 10);
  if (d.length > 10) out += ":" + d.slice(10, 12);
  return out;
};
// "dd-mm-jjjj, uu:mm" -> ISO "YYYY-MM-DDTHH:MM" (of null als ongeldig)
const parseDT = (txt) => {
  const m = /^(\d{2})-(\d{2})-(\d{4}), (\d{2}):(\d{2})$/.exec(txt);
  if (!m) return null;
  const [, dd, mm, yy, hh, mi] = m.map(Number);
  const d = new Date(yy, mm - 1, dd, hh, mi);
  const ok = d.getFullYear() === yy && d.getMonth() === mm - 1 && d.getDate() === dd && hh < 24 && mi < 60;
  return ok ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}` : null;
};
const store = {
  get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

/* ---------- state ---------- */
const S = { stations: [], klaar: 6, namen: [], me: { station: store.get("station") } };

/* ---------- invoervelden van de kopgegevens (met controle) ---------- */
const isoWeek = (d = new Date()) => {
  const t0 = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t0.setUTCDate(t0.getUTCDate() + 4 - (t0.getUTCDay() || 7));
  return Math.ceil(((t0 - Date.UTC(t0.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
};
const digits = (x) => x.replace(/\D/g, "");
const HEADER_FIELDS = [
  { key: "dealnummer", label: "deal", prefix: "S", maxlength: 5, required: true, digitsOnly: true,
    toText: (v) => digits((v || "").replace(/^S/i, "")), toValue: (x) => (x ? "S" + x : ""),
    normalize: (x) => digits(x.replace(/^S/i, "")).slice(0, 5),
    error: (x) => (x && x.length !== 5 ? "Moet 5 cijfers zijn" : null) },
  { key: "volgnummer", label: "volgnr", maxlength: 6, required: false, digitsOnly: true,
    toText: (v) => digits(v || ""), toValue: (x) => x, normalize: (x) => digits(x).slice(0, 6), error: () => null },
  { key: "productieweek", label: "week", maxlength: 2, required: true, digitsOnly: true,
    toText: (v) => digits(v || ""), toValue: (x) => x, normalize: (x) => digits(x).slice(0, 2),
    error: (x) => (x && (+x < 1 || +x > 52) ? "Kies week 1 t/m 52" : null),
    warn: (x) => {
      if (!x || +x < 1 || +x > 52) return null;
      const cur = isoWeek(), d = Math.abs(+x - cur);
      return Math.min(d, 52 - d) > 2 ? `Let op: nu is het week ${cur}` : null;
    } },
  { key: "kuipcode", label: "kuip", maxlength: 12, required: true,
    toText: (v) => v || "", toValue: (x) => x,
    normalize: (x) => { const d = digits(x).slice(0, 11); return d.length > 6 ? d.slice(0, 6) + "-" + d.slice(6) : d; },
    error: (x) => (x && !/^\d{6}-\d{5}$/.test(x) ? "Formaat: 000000-00000" : null) },
];
// Bouwt één invulveld. onChange(value, error) wordt na elke wijziging aangeroepen.
// Meldingen (fout/waarschuwing) verschijnen pas als je het veld verlaat, niet tijdens het typen.
function headerField(def, value, onChange, disabled = false) {
  const hint = h("div", { class: "hint" });
  const label = h("label", { class: "field" });
  let rejected = false; // tijdens het typen zijn er tekens weggehaald (alleen cijfers)
  const problem = (x) => def.error(x) || (def.required && !x ? "Verplicht" : null);
  const show = (x) => {
    const err = problem(x) || (rejected ? "Alleen cijfers" : null);
    const warn = err ? null : def.warn ? def.warn(x) : null;
    label.className = "field" + (err ? " bad" : warn ? " warn" : "");
    hint.textContent = err || warn || "";
    rejected = false;
    return problem(x);
  };
  const input = h("input", { inputmode: "numeric", autocomplete: "off", maxlength: def.maxlength, disabled,
    value: def.toText(value),
    onblur: () => show(input.value),
    oninput: (e) => {
      const raw = e.target.value;
      if (def.digitsOnly && /\D/.test(def.key === "dealnummer" ? raw.replace(/^S/i, "") : raw)) rejected = true;
      e.target.value = def.normalize(raw);
      label.className = "field"; hint.textContent = ""; // niet storen tijdens het typen
      onChange(def.toValue(e.target.value), problem(e.target.value));
    } });
  label.append(t(def.label), def.prefix ? h("div", { class: "prefixed" }, h("span", { class: "prefix" }, def.prefix), input) : input, hint);
  if (def.toText(value)) show(def.toText(value));
  return { el: label, input, validate: () => show(input.value) };
}
let pollTimer = null;

/* ---------- save queue: autosave per sectie, met retry ---------- */
const saves = new Map(); // key -> {timer, fn}
let pending = 0;
function setSaveState(kind) {
  const el = $("#savestate");
  el.className = "savestate show" + (kind === "err" ? " err" : "");
  el.textContent = kind === "saving" ? t("saving") : kind === "err" ? t("saveFailed") : t("saved");
  clearTimeout(setSaveState.t);
  if (kind === "ok") setSaveState.t = setTimeout(() => (el.className = "savestate"), 1500);
}
function queueSave(key, fn, delay = 600) {
  const prev = saves.get(key);
  if (prev) clearTimeout(prev.timer);
  setSaveState("saving");
  const run = async () => {
    saves.delete(key);
    pending++;
    try {
      await fn();
      pending--;
      if (!pending && !saves.size) setSaveState("ok");
    } catch (e) {
      pending--;
      setSaveState("err");
      saves.set(key, { timer: setTimeout(run, 3000), fn });
    }
  };
  saves.set(key, { timer: setTimeout(run, delay), fn });
}
async function flushSaves() {
  const entries = [...saves.entries()];
  for (const [key, s] of entries) { clearTimeout(s.timer); saves.delete(key); try { await s.fn(); } catch { setSaveState("err"); } }
}
window.addEventListener("beforeunload", (e) => { if (saves.size || pending) { e.preventDefault(); e.returnValue = ""; } });

/* ---------- topbar: wie ben ik ---------- */
function renderWho() {
  const st = $("#me-station");
  st.replaceChildren(h("option", { value: "" }, t("choose")),
    ...S.stations.map((s) => h("option", { value: s.nummer, selected: String(s.nummer) === S.me.station }, `Station ${s.nummer}`)));
  st.onchange = () => { S.me.station = st.value; store.set("station", st.value); route(); };
}

/* ---------- routing ---------- */
function route() {
  clearInterval(pollTimer);
  const hash = location.hash.replace(/^#\/?/, "");
  const [view, arg] = hash.split("/");
  const app = $("#app");
  app.replaceChildren();
  flushSaves().then(() => {
    if (view === "form" && arg) return viewForm(app, decodeURIComponent(arg));
    if (view === "config") return viewConfig(app);
    return viewHome(app);
  }).catch((e) => app.replaceChildren(h("div", { class: "card" }, "Fout: " + e.message)));
}
window.addEventListener("hashchange", route);

/* ---------- home ---------- */
async function viewHome(app) {
  const wrap = h("div");
  app.append(wrap);
  let search = "", showDone = false, forms = [];
  const draw = () => {
    const q = search.toLowerCase();
    const match = (f) => !q || [f.dealnummer, f.volgnummer, f.kuipcode, f.productieweek].some((v) => (v || "").toLowerCase().includes(q));
    const mine = forms.filter((f) => String(f.huidig_station) === S.me.station && match(f));
    const others = forms.filter((f) => !mine.includes(f) && match(f) && (showDone || f.huidig_station !== S.klaar));
    const item = (f, isMine) => h("a", { class: "item" + (isMine ? " mine" : ""), href: "#/form/" + encodeURIComponent(f.id) },
      h("span", {}, h("strong", {}, `Deal ${f.dealnummer}`), h("span", { class: "muted" }, (f.volgnummer ? ` · volgnr ${f.volgnummer}` : "") + ` · kuip ${f.kuipcode}` + (f.productieweek ? ` · week ${f.productieweek}` : ""))),
      h("span", { class: "badge " + (f.huidig_station === S.klaar ? "done" : "cur") },
        f.huidig_station === S.klaar ? t("done") : `${t("station")} ${f.huidig_station}`));
    const mineBox = h("div", { class: "card" }, h("h2", {}, t("forMyStation")),
      !S.me.station ? h("p", { class: "muted" }, t("pickStation"))
        : mine.length ? h("div", { class: "list" }, mine.map((f) => item(f, true)))
        : h("p", { class: "muted" }, t("nothingWaiting")));
    wrap.replaceChildren(
      h("div", { class: "spread", style: "margin-bottom:1rem" },
        h("h1", {}, "Formulieren"),
        h("button", { class: "big", onclick: () => newFormDialog(wrap) }, "+ " + t("newForm"))),
      h("div", { id: "new-slot" }),
      mineBox,
      h("div", { class: "card" },
        h("div", { class: "spread" }, h("h2", {}, t("allForms")),
          h("a", { class: "btn small ghost", href: "/api/export.xlsx" }, t("exportAll"))),
        h("div", { class: "row", style: "margin:.5rem 0 1rem" },
          h("input", { type: "search", placeholder: t("search"), value: search, oninput: (e) => { search = e.target.value; keepFocus(draw); } }),
          h("label", { style: "display:flex;gap:.5rem;align-items:center;flex:0 0 auto" },
            h("input", { type: "checkbox", style: "width:24px;min-height:24px", checked: showDone, onchange: (e) => { showDone = e.target.checked; draw(); } }), t("showDone"))),
        others.length ? h("div", { class: "list" }, others.map((f) => item(f, false))) : h("p", { class: "muted" }, "–")));
  };
  const keepFocus = (fn) => { fn(); const i = $("input[type=search]", wrap); i.focus(); i.setSelectionRange(i.value.length, i.value.length); };
  const load = async () => { forms = (await api("forms")).formulieren; draw(); };
  await load();
  pollTimer = setInterval(() => { if (document.activeElement?.type !== "search" && !$("#new-slot form")) load().catch(() => {}); }, 8000);
}

function newFormDialog(wrap) {
  const slot = $("#new-slot", wrap);
  if (slot.firstChild) return;
  const f = { dealnummer: "", volgnummer: "", productieweek: "", kuipcode: "" };
  const err = h("div", { class: "errlist", style: "display:none" });
  const fields = HEADER_FIELDS.map((def) => headerField(def, "", (v) => (f[def.key] = v)));
  const form = h("form", { class: "card", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (fields.map((x) => x.validate()).some(Boolean)) { err.textContent = "Controleer de rood gemarkeerde velden."; err.style.display = ""; return; }
    try {
      const created = await api("forms", { method: "POST", body: f });
      location.hash = "#/form/" + encodeURIComponent(created.id);
    } catch (ex) { err.textContent = ex.message; err.style.display = ""; }
  } },
    h("h2", {}, t("newForm")),
    h("div", { class: "row" }, fields.map((x) => x.el)),
    err,
    h("div", { class: "row", style: "margin-top:1rem" },
      h("button", { type: "submit" }, t("create")),
      h("button", { type: "button", class: "ghost", onclick: () => slot.replaceChildren() }, t("cancel"))));
  slot.append(form);
  $("input", form).focus();
}

/* ---------- formulier ---------- */
async function viewForm(app, id) {
  const form = await api("forms/" + encodeURIComponent(id));
  const unlocked = new Set();
  let showAll = !S.me.station; // met een gekozen station zie je alleen je eigen station
  const wrap = h("div", { class: "form-view" });
  app.append(wrap);

  const saveHeader = (key) => queueSave(`h:${id}:${key}`, () => api(`forms/${encodeURIComponent(id)}/header`, { method: "PUT",
    body: { [key]: form[key] } }));
  const saveSection = (n) => queueSave(`s:${id}:${n}`, () => api(`forms/${encodeURIComponent(id)}/stations/${n}`, { method: "PUT", body: form.stations[n] }));

  // Verwijderen: bevestiging + PIN; de server verplaatst het bestand naar data/verwijderd/.
  const deleteForm = async () => {
    if (!confirm(`Bon ${form.dealnummer} (${form.kuipcode}) verwijderen?`)) return;
    const pin = prompt("PIN om te verwijderen:");
    if (!pin) return;
    try {
      await flushSaves();
      await api(`forms/${encodeURIComponent(id)}/verwijderen`, { method: "POST", body: { pin } });
      toast("Bon verwijderd");
      location.hash = "#/";
    } catch (e) { toast(e.message, true); }
  };

  const draw = () => {
    const scrollY = window.scrollY;
    wrap.replaceChildren(
      h("div", { class: "spread no-print", style: "margin-bottom:1rem" },
        h("a", { class: "btn ghost", href: "#/" }, t("back")),
        h("div", { class: "row", style: "flex:0 0 auto" },
          h("button", { class: "ghost", onclick: () => { const was = showAll; showAll = true; draw(); window.print(); showAll = was; draw(); } }, t("print")),
          h("a", { class: "btn ghost", href: `/api/forms/${encodeURIComponent(id)}/export.xlsx` }, t("exportOne")),
          h("button", { class: "ghost", style: "color:var(--bad)", onclick: deleteForm }, "Verwijderen"))),
      h("div", { class: "card head-card" },
        h("div", { class: "row" },
          HEADER_FIELDS.map((def) => headerField(def, form[def.key], (v, err) => { if (!err) { form[def.key] = v; saveHeader(def.key); } }).el))),
      ...(S.me.station ? [h("div", { class: "no-print", style: "margin-bottom:1rem" },
        h("button", { class: "ghost small", onclick: () => { showAll = !showAll; draw(); } },
          showAll ? `Alleen station ${S.me.station} tonen` : "Alle stations tonen"))] : []),
      ...S.stations.filter((st) => showAll || String(st.nummer) === S.me.station).map((st) => sectionCard(st)));
    window.scrollTo(0, scrollY);
  };

  function sectionCard(st) {
    const n = String(st.nummer);
    const sec = form.stations[n];
    const isCurrent = form.huidig_station === st.nummer;
    const editable = isCurrent || unlocked.has(n);
    const dis = !editable;
    const change = () => saveSection(n);

    const nameOptions = [...new Set([sec.naam, ...S.namen].filter(Boolean))];
    const checkRow = (c) => {
      const seg = h("div", { class: "seg" });
      const paint = () => seg.replaceChildren(...["ok", "fout"].map((v) =>
        h("button", { type: "button", disabled: dis, class: (sec.checks[c.id] === v ? "on " : "") + v, "aria-label": v === "ok" ? "Goed" : "Fout",
          onclick: () => { if (sec.checks[c.id] === v) delete sec.checks[c.id]; else sec.checks[c.id] = v; paint(); change(); } }, v === "ok" ? "✓" : "✗")));
      paint();
      return h("div", { class: "check" }, h("span", { class: "label" }, c.label), seg);
    };

    const lijstBlock = () => {
      if (!st.lijst) return null;
      const L = st.lijst;
      const box = h("div");
      const visible = () => !L.alleen_bij || sec.resultaat === L.alleen_bij;
      const lastInput = () => { const ins = box.querySelectorAll(".lijst-row input"); return ins[ins.length - 1]; };
      const paint = () => {
        if (!visible()) { box.replaceChildren(); return; }
        if (L.alleen_bij && !sec.lijst.length && !dis) sec.lijst.push({ omschrijving: "", opgelost: "" });
        box.replaceChildren(
          ...(L.kop ? [h("h3", {}, L.kop)] : []),
          ...sec.lijst.map((r, i) => {
            const seg = h("div", { class: "seg" });
            const paintSeg = () => seg.replaceChildren(...["ok", "fout"].map((v) =>
              h("button", { type: "button", disabled: dis, class: (r.opgelost === v ? "on " : "") + v,
                onclick: () => { r.opgelost = r.opgelost === v ? "" : v; paintSeg(); change(); } }, v === "ok" ? "✓" : "✗")));
            paintSeg();
            return h("div", { class: "lijst-row" },
              h("label", { class: "field grow" }, L.veld_label,
                h("input", { value: r.omschrijving, disabled: dis, oninput: (e) => { r.omschrijving = e.target.value; change(); } })),
              L.opgelost ? h("span", { class: "opgelost" }, "Opgelost?", seg) : null,
              h("button", { type: "button", class: "del edit-only", "aria-label": t("remove"), onclick: () => { sec.lijst.splice(i, 1); paint(); change(); } }, "🗑"));
          }),
          h("button", { type: "button", class: "ghost small edit-only", onclick: () => { sec.lijst.push({ omschrijving: "", opgelost: "" }); paint(); change(); lastInput()?.focus(); } }, "+ " + L.toevoegen));
      };
      box.repaint = paint;
      paint();
      return box;
    };

    const resultaatBlock = (lijstBox) => {
      if (!st.resultaat) return null;
      const seg = h("div", { class: "seg text" });
      const paint = () => seg.replaceChildren(...st.resultaat.opties.map((o) =>
        h("button", { type: "button", disabled: dis, class: (sec.resultaat === o ? "on " : "") + (o === "Goed" ? "ok" : "fout"),
          onclick: () => { sec.resultaat = sec.resultaat === o ? "" : o; paint(); lijstBox?.repaint(); change(); } }, o)));
      paint();
      return h("div", { class: "check", style: "margin-top:.5rem" }, h("strong", { class: "label" }, st.resultaat.label), seg);
    };
    // Eindcontrole: vragenlijst uit config/eindcontrole.json. Een vraag met `toon_als` verschijnt pas als
    // de vraag waar hij van afhangt (zelf ook zichtbaar) een van de genoemde antwoorden heeft.
    const ecBlock = () => {
      const EC = st.eindcontrole;
      if (!EC) return null;
      const ans = (sec.eindcontrole = sec.eindcontrole || {});
      const byId = Object.fromEntries(EC.secties.flatMap((s) => s.vragen).map((q) => [q.id, q]));
      const visible = (q) => !q.toon_als || (visible(byId[q.toon_als.vraag]) && q.toon_als.is.includes(ans[q.toon_als.vraag]));
      const box = h("div", { class: "ec" });
      const hint = (q) => (q.hint ? h("small", { class: "ec-hint" }, q.hint) : null);
      const question = (q) => {
        const v = ans[q.id] || "";
        if (q.type === "tekst")
          return h("label", { class: "field ec-q" }, q.label, hint(q),
            h("input", { value: v, disabled: dis, oninput: (e) => { ans[q.id] = e.target.value; change(); } }));
        if (q.type === "meerkeuze") {
          const picked = () => v.split(", ").filter(Boolean);
          return h("div", { class: "ec-q" },
            h("div", { class: "check" }, h("span", { class: "label" }, q.label, hint(q)),
              h("div", { class: "seg text" }, q.opties.map((o) =>
                h("button", { type: "button", disabled: dis, class: picked().includes(o) ? "on pick" : "pick",
                  onclick: () => {
                    const now = new Set(picked());
                    now.has(o) ? now.delete(o) : now.add(o);
                    const joined = q.opties.filter((x) => now.has(x)).join(", ");
                    if (joined) ans[q.id] = joined; else delete ans[q.id];
                    paint(); change();
                  } }, o)))));
        }
        const bad = (o) => (q.fout || []).includes(o) || !!q.meldingen?.[o];
        return h("div", { class: "ec-q" },
          h("div", { class: "check" }, h("span", { class: "label" }, q.label, hint(q)),
            h("div", { class: "seg text" }, q.opties.map((o) =>
              h("button", { type: "button", disabled: dis, class: (v === o ? "on " : "") + (bad(o) ? "fout" : "pick"),
                onclick: () => { if (ans[q.id] === o) delete ans[q.id]; else ans[q.id] = o; paint(); change(); } }, o)))),
          q.meldingen?.[v] ? h("div", { class: "ec-melding" }, q.meldingen[v]) : null,
          q.afbeelding ? h("img", { class: "ec-img", src: q.afbeelding, alt: "" }) : null);
      };
      const paint = () => box.replaceChildren(h("h3", {}, EC.titel),
        ...EC.secties.map((s) => {
          const qs = s.vragen.filter(visible);
          return qs.length || s.intro ? h("div", { class: "ec-sec" }, h("h4", {}, s.titel),
            s.intro ? h("p", { class: "ec-intro" }, s.intro) : null, h("div", { class: "ec-list" }, qs.map(question))) : null;
        }).filter(Boolean)); // replaceChildren zou een null als de tekst "null" tonen
      paint();
      return box;
    };
    const ecBox = ecBlock();

    const lijstBox = lijstBlock();
    const resBlock = resultaatBlock(lijstBox);
    const lijstEnResultaat = st.lijst && st.lijst.alleen_bij ? [resBlock, lijstBox] : [lijstBox, resBlock];

    const errBox = h("div", { class: "errlist", style: "display:none" });
    const lastStation = st.nummer === S.stations[S.stations.length - 1].nummer;
    const finishBtn = h("button", { class: "big edit-only", onclick: async () => {
      await flushSaves();
      try {
        const updated = await api(`forms/${encodeURIComponent(id)}/stations/${n}/afronden`, { method: "POST" });
        Object.assign(form, updated);
        toast(updated.huidig_station === S.klaar ? t("allDone") : t("handedOver", updated.huidig_station));
        unlocked.delete(n);
        draw();
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (e) {
        errBox.textContent = e.status === 422 ? `${t("notComplete")} ${e.message.replace("Nog niet compleet: ", "")}` : e.message;
        errBox.style.display = "";
      }
    } }, lastStation ? t("finishLast") : `${t("finish")} →`);

    const naamSel = h("select", { disabled: dis, onchange: (e) => { sec.naam = e.target.value; change(); } },
      h("option", { value: "" }, t("choose")),
      nameOptions.map((nm) => h("option", { value: nm, selected: nm === sec.naam }, nm)));
    const nuInput = h("input", { type: "text", inputmode: "numeric", autocomplete: "off", placeholder: "dd-mm-jjjj, uu:mm", maxlength: 17,
      value: fmtDT(sec.datumtijd), disabled: dis,
      oninput: (e) => {
        e.target.value = maskDT(e.target.value);
        if (!e.target.value) { sec.datumtijd = ""; e.target.setCustomValidity(""); change(); return; }
        const iso = parseDT(e.target.value);
        e.target.style.outline = iso || e.target.value.length < 17 ? "" : "3px solid var(--bad)";
        if (iso) { sec.datumtijd = iso; change(); }
      } });

    return h("section", { "data-station": n, class: "card section" + (isCurrent ? " current" : "") + (editable ? "" : " locked") },
      h("div", { class: "section-head" },
        h("h2", {}, `${t("station")} ${st.nummer}`),
        sec.afgerond ? h("span", { class: "finished-note" }, `✓ ${t("finishedAt")} ${fmtDT(sec.afgerond)}`)
          : isCurrent ? h("span", { class: "badge cur" }, "Nu aan de beurt") : h("span", { class: "badge" }, "Nog niet aan de beurt"),
        !editable ? h("button", { class: "ghost small no-print", onclick: () => { unlocked.add(n); draw(); } }, t("edit")) : null),
      h("ul", { class: "tasks" }, st.taken.map((x) => h("li", {}, x))),
      h("div", { class: "row" },
        h("label", { class: "field" }, st.datumtijd_label,
          h("div", { class: "nu-row" }, nuInput,
            h("button", { type: "button", class: "ghost", disabled: dis, onclick: () => { sec.datumtijd = nowLocal(); nuInput.value = fmtDT(sec.datumtijd); nuInput.style.outline = ""; change(); } }, t("now")))),
        h("label", { class: "field" }, t("time"),
          h("input", { inputmode: "decimal", value: sec.tijd, disabled: dis, oninput: (e) => { sec.tijd = e.target.value; change(); } }))),
      ...st.groepen.map((g) => h("div", { class: "group" }, h("h3", {}, g.titel), h("div", { class: "checks" }, g.checks.map(checkRow)))),
      ecBox,
      ...lijstEnResultaat,
      h("label", { class: "field notes", style: "margin-top:1rem" }, t("notes"),
        h("textarea", { disabled: dis, oninput: (e) => { sec.opmerkingen = e.target.value; change(); } }, sec.opmerkingen)),
      h("div", { class: "row name-row", style: "margin-top:1rem;align-items:end" },
        h("label", { class: "field" }, t("name"), naamSel),
        finishBtn),
      errBox);
  }

  draw();
  if (S.stations.some((s) => s.nummer === form.huidig_station)) {
    const cur = $(".section.current", wrap);
    if (cur && S.me.station === String(form.huidig_station)) cur.scrollIntoView({ block: "start" });
  }
}

/* ---------- config: namen ---------- */
async function viewConfig(app) {
  const cfg = await api("config");
  const names = cfg.namen;
  const wrap = h("div");
  app.append(wrap);
  const save = async () => { const r = await api("config", { method: "PUT", body: { namen: names } }); S.namen = r.namen; names.splice(0, names.length, ...r.namen); renderWho(); };
  const draw = () => {
    const input = h("input", { placeholder: "Naam", autocomplete: "off" });
    const add = async () => {
      const v = input.value.trim();
      if (!v) return;
      names.push(v);
      try { await save(); toast("Opgeslagen"); } catch (e) { toast(e.message, true); }
      draw();
      $("input", wrap).focus();
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
    wrap.replaceChildren(
      h("a", { class: "btn ghost", href: "#/", style: "margin-bottom:1rem" }, t("back")),
      h("div", { class: "card" },
        h("h1", {}, "Config"),
        h("h2", {}, "Namen"),
        h("p", { class: "muted" }, "Deze namen kunnen de stations kiezen. Ze worden bewaard in data/config.json."),
        h("ul", { class: "names" }, names.map((n, i) => h("li", {}, n,
          h("button", { class: "ghost small", onclick: async () => { names.splice(i, 1); try { await save(); } catch (e) { toast(e.message, true); } draw(); } }, t("remove"))))),
        h("div", { class: "row" }, input, h("button", { onclick: add }, t("addName")))),
      updateCard());
  };
  draw();
}

/* ---------- software-update (git pull + herstart, met PIN) ---------- */
function updateCard() {
  const pin = h("input", { type: "password", inputmode: "numeric", autocomplete: "off", placeholder: "PIN" });
  const status = h("p", { class: "muted" });
  const btn = h("button", { onclick: async () => {
    btn.disabled = true;
    status.textContent = "Bezig met updaten…";
    try {
      const r = await api("update", { method: "POST", body: { pin: pin.value } });
      status.textContent = r.bericht + (r.bijgewerkt ? " (" + r.versie + ")" : "");
      if (r.bijgewerkt) await waitForRestart(S.versie);
    } catch (e) { status.textContent = ""; toast(e.message, true); }
    btn.disabled = false;
    pin.value = "";
  } }, "Update");
  return h("div", { class: "card" }, h("h2", {}, "Software-update"),
    h("p", { class: "muted" }, "Haalt de nieuwste versie op en herstart de server. Huidige versie: " + (S.versie || "onbekend")),
    h("div", { class: "row" }, pin, btn), status);
}
// Na een update gaat de server even uit: wacht tot hij terug is met een nieuwe versie en laad dan de pagina opnieuw.
async function waitForRestart(oud) {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try { if ((await api("version")).versie !== oud) return location.reload(); } catch { /* server nog uit */ }
  }
  toast("De server is niet teruggekomen, controleer de server", true);
}
// Andere Chromebooks: melding als de server een nieuwere versie draait dan deze pagina.
function watchVersion() {
  setInterval(async () => {
    try {
      const v = (await api("version")).versie;
      if (S.versie && v !== S.versie && !$("#newversion"))
        document.body.append(h("div", { id: "newversion", class: "update-banner" }, "Er is een nieuwe versie. ",
          h("button", { onclick: () => location.reload() }, "Herlaad")));
    } catch { /* server tijdelijk weg */ }
  }, 60000);
}

/* ---------- start ---------- */
(async function init() {
  try {
    const [st, cfg] = await Promise.all([api("stations"), api("config")]);
    S.stations = st.stations; S.klaar = st.klaar; S.namen = cfg.namen;
    S.versie = (await api("version")).versie;
  } catch (e) {
    $("#app").textContent = "Kan de server niet bereiken: " + e.message;
    return;
  }
  renderWho();
  route();
  watchVersion();
})();
