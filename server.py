#!/usr/bin/env python3
"""Productieformulier server.

Serves the web app and stores every form as one JSON file in DATA_DIR/forms/.
Names for the dropdowns live in DATA_DIR/config.json.

Run:  .venv/bin/python server.py        (env: PORT=8000, DATA_DIR=./data)
"""
import hmac
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
DATA_DIR = Path(os.environ.get("DATA_DIR", ROOT / "data"))
FORMS_DIR = DATA_DIR / "forms"
CONFIG_FILE = DATA_DIR / "config.json"
STATIONS = json.loads((ROOT / "config" / "stations.json").read_text(encoding="utf-8"))["stations"]


VRAGENLIJSTEN = ["eindcontrole.json", "testen.json"]  # elk bestand hoort bij het station dat erin staat


def attach_vragenlijsten():
    """Hangt de vragenlijsten uit config/ aan hun station (onder de sleutel "eindcontrole")."""
    for naam in VRAGENLIJSTEN:
        path = ROOT / "config" / naam
        if not path.exists():
            continue
        ec = json.loads(path.read_text(encoding="utf-8"))
        nummer = ec.pop("station")
        station = next(s for s in STATIONS if s["nummer"] == nummer)
        seen = set()
        for sectie in ec["secties"]:
            for q in sectie["vragen"]:
                cond = q.get("toon_als")
                # een vraag mag alleen afhangen van een eerdere vraag, en id's zijn uniek
                if q["id"] in seen or (cond and cond["vraag"] not in seen):
                    raise ValueError(f"config/{naam}: ongeldige vraag {q['id']!r}")
                seen.add(q["id"])
        station["eindcontrole"] = ec


attach_vragenlijsten()
STATION_NUMBERS = [s["nummer"] for s in STATIONS]
LAST_STATION = max(STATION_NUMBERS)
DONE = LAST_STATION + 1  # huidig_station value of a finished form

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
LOCK = threading.Lock()  # one writer at a time; plenty for 5 stations

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
}
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


# ---------------------------------------------------------------- storage

def now_iso():
    return datetime.now().isoformat(timespec="seconds")


def write_json(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)  # atomic: a crash never leaves a half-written form


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def form_path(form_id):
    if not ID_RE.match(form_id):
        raise ApiError(400, "Ongeldig formulier-id")
    return FORMS_DIR / f"{form_id}.json"


def load_form(form_id):
    p = form_path(form_id)
    if not p.exists():
        raise ApiError(404, "Formulier niet gevonden")
    return read_json(p)


def list_forms():
    forms = []
    if FORMS_DIR.exists():
        for p in FORMS_DIR.glob("*.json"):
            try:
                forms.append(read_json(p))
            except (OSError, ValueError):
                continue
    forms.sort(key=lambda f: f.get("gewijzigd", ""), reverse=True)
    return forms


def load_config():
    if CONFIG_FILE.exists():
        return read_json(CONFIG_FILE)
    return {"namen": []}


def ec_questions(station):
    """[(titel van de sectie, vraag)] van de eindcontrole van dit station (leeg als er geen is)."""
    ec = station.get("eindcontrole")
    return [(sec["titel"], q) for sec in ec["secties"] for q in sec["vragen"]] if ec else []


def ec_visible(station, answers):
    """Id's van de vragen die bij deze antwoorden getoond worden (vraag zichtbaar + antwoord klopt)."""
    qs = {q["id"]: q for _, q in ec_questions(station)}
    memo = {}

    def vis(qid):
        if qid not in memo:
            cond = qs[qid].get("toon_als")
            memo[qid] = not cond or (vis(cond["vraag"]) and answers.get(cond["vraag"]) in cond["is"])
        return memo[qid]

    return {qid for qid in qs if vis(qid)}


def ec_rows(station, sec):
    """[(sectietitel, vraag, antwoord)] van de zichtbare vragen; antwoord is "" als nog niet ingevuld."""
    answers = sec.get("eindcontrole", {})
    vis = ec_visible(station, answers)
    return [(t, q, answers.get(q["id"], "")) for t, q in ec_questions(station) if q["id"] in vis]


def empty_section(station):
    sec = {"naam": "", "tijd": "", "datumtijd": "", "checks": {}, "opmerkingen": "", "afgerond": None}
    if station.get("eindcontrole"):
        sec["eindcontrole"] = {}
    if station.get("lijst"):
        sec["lijst"] = []
    if station.get("resultaat"):
        sec["resultaat"] = ""
    return sec


def slug(text):
    return re.sub(r"[^A-Za-z0-9._-]+", "_", str(text).strip()).strip("._-")


def clean_str(v, limit=2000):
    return v.strip()[:limit] if isinstance(v, str) else ""


def clean_section(station, body):
    """Only keep known fields so a bad client can't write junk into the file."""
    sec = empty_section(station)
    sec["naam"] = clean_str(body.get("naam"), 100)
    sec["tijd"] = clean_str(body.get("tijd"), 20)
    sec["datumtijd"] = clean_str(body.get("datumtijd"), 25)
    sec["opmerkingen"] = clean_str(body.get("opmerkingen"), 5000)
    known = {c["id"] for g in station["groepen"] for c in g["checks"]}
    checks = body.get("checks") if isinstance(body.get("checks"), dict) else {}
    sec["checks"] = {k: v for k, v in checks.items() if k in known and v in ("ok", "fout")}
    if station.get("eindcontrole"):
        qs = {q["id"]: q for _, q in ec_questions(station)}
        given = body.get("eindcontrole") if isinstance(body.get("eindcontrole"), dict) else {}
        for qid, v in given.items():
            q = qs.get(qid)
            if not q or not isinstance(v, str):
                continue
            if q["type"] == "keuze":
                v = v if v in q["opties"] else ""
            elif q["type"] == "meerkeuze":
                # opgeslagen als "a, b" in de volgorde van de opties
                gekozen = {x.strip() for x in v.split(",")}
                v = ", ".join(o for o in q["opties"] if o in gekozen)
            else:
                v = clean_str(v, 1000)
            if v:
                sec["eindcontrole"][qid] = v
    if station.get("lijst"):
        rows = body.get("lijst") if isinstance(body.get("lijst"), list) else []
        sec["lijst"] = [
            {"omschrijving": clean_str(r.get("omschrijving"), 500),
             "opgelost": r.get("opgelost") if r.get("opgelost") in ("ok", "fout") else ""}
            for r in rows if isinstance(r, dict)
        ]
    if station.get("resultaat"):
        opts = station["resultaat"]["opties"]
        sec["resultaat"] = body.get("resultaat") if body.get("resultaat") in opts else ""
    return sec


# ---------------------------------------------------------------- API actions

def station_def(n):
    for s in STATIONS:
        if s["nummer"] == n:
            return s
    raise ApiError(404, "Onbekend station")


HEADER_RULES = {
    # veld: (regex, foutmelding, verplicht)
    "dealnummer": (re.compile(r"^S\d{5}$"), "Dealnummer moet bestaan uit de letter S en 5 cijfers (bijv. S12345)", True),
    "volgnummer": (re.compile(r"^\d{1,6}$"), "Volgnummer mag alleen cijfers bevatten", False),
    "productieweek": (re.compile(r"^(?:[1-9]|[1-4]\d|5[0-2])$"), "Productieweek moet tussen 1 en 52 liggen", True),
    "kuipcode": (re.compile(r"^\d{6}-\d{5}$"), "Code van de kuip moet het formaat 6 cijfers, streepje, 5 cijfers hebben (bijv. 729473-73829)", True),
}


def validate_header_field(key, value):
    pattern, message, required = HEADER_RULES[key]
    value = clean_str(value, 50)
    if not value:
        if required:
            raise ApiError(422, message)
        return ""
    if not pattern.match(value):
        raise ApiError(422, message)
    return value


def api_create_form(body):
    deal = validate_header_field("dealnummer", body.get("dealnummer"))
    volg = validate_header_field("volgnummer", body.get("volgnummer"))
    week = validate_header_field("productieweek", body.get("productieweek"))
    kuip = validate_header_field("kuipcode", body.get("kuipcode"))
    form_id = slug(f"{deal}_{kuip}")
    if not form_id or not ID_RE.match(form_id):
        raise ApiError(400, "Dealnummer/kuipcode bevat geen bruikbare tekens")
    with LOCK:
        if form_path(form_id).exists():
            raise ApiError(409, "Er bestaat al een formulier met dit dealnummer en deze kuipcode")
        form = {
            "id": form_id,
            "dealnummer": deal,
            "volgnummer": volg,
            "productieweek": week,
            "kuipcode": kuip,
            "aangemaakt": now_iso(),
            "gewijzigd": now_iso(),
            "huidig_station": STATION_NUMBERS[0],
            "stations": {str(s["nummer"]): empty_section(s) for s in STATIONS},
        }
        write_json(form_path(form_id), form)
    return form


def api_save_header(form_id, body):
    with LOCK:
        form = load_form(form_id)
        for key in HEADER_RULES:
            if key in body:
                form[key] = validate_header_field(key, body[key])
        form["gewijzigd"] = now_iso()
        write_json(form_path(form_id), form)
    return form


def api_save_section(form_id, n, body):
    station = station_def(n)
    with LOCK:
        form = load_form(form_id)
        old = form["stations"].get(str(n)) or empty_section(station)
        sec = clean_section(station, body)
        sec["afgerond"] = old.get("afgerond")  # only /afronden may set this
        form["stations"][str(n)] = sec
        form["gewijzigd"] = now_iso()
        write_json(form_path(form_id), form)
    return form


def missing_for_finish(station, sec):
    missing = []
    if not sec.get("naam"):
        missing.append("naam")
    for g in station["groepen"]:
        for c in g["checks"]:
            if c["id"] not in sec["checks"]:
                missing.append(c["label"])
    for titel, q, answer in ec_rows(station, sec):
        if not answer:
            missing.append(f"{titel}: {q['label']}")
    if station.get("resultaat") and not sec.get("resultaat"):
        missing.append(station["resultaat"]["label"])
    return missing


def api_finish_section(form_id, n):
    station = station_def(n)
    with LOCK:
        form = load_form(form_id)
        sec = form["stations"][str(n)]
        missing = missing_for_finish(station, sec)
        if missing:
            raise ApiError(422, "Nog niet compleet: " + "; ".join(missing))
        if not sec.get("datumtijd"):
            sec["datumtijd"] = now_iso()[:16]
        sec["afgerond"] = now_iso()
        if form["huidig_station"] == n:
            idx = STATION_NUMBERS.index(n)
            form["huidig_station"] = STATION_NUMBERS[idx + 1] if idx + 1 < len(STATION_NUMBERS) else DONE
        form["gewijzigd"] = now_iso()
        write_json(form_path(form_id), form)
    return form


def api_save_config(body):
    names = body.get("namen") if isinstance(body.get("namen"), list) else []
    seen, clean = set(), []
    for n in names:
        n = clean_str(n, 100)
        if n and n.lower() not in seen:
            seen.add(n.lower())
            clean.append(n)
    with LOCK:
        write_json(CONFIG_FILE, {"namen": clean})
    return {"namen": clean}


# ---------------------------------------------------------------- Updaten (knop in Config)

UPDATE_EXIT_CODE = 75  # niet-0, zodat systemd (Restart=on-failure) de server opnieuw start
UPDATE_LOCK = threading.Lock()
PIN_FAILS = {"n": 0, "tot": 0.0}


def git(*args, timeout=60):
    r = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, timeout=timeout)
    return r.returncode, (r.stdout + r.stderr).strip()


def git_version():
    try:
        code, out = git("rev-parse", "--short", "HEAD")
        return out if code == 0 else "onbekend"
    except (OSError, subprocess.SubprocessError):
        return "onbekend"


RUNNING_VERSION = git_version()


def update_pin():
    """PIN uit de omgevingsvariabele UPDATE_PIN of uit data/update_pin (niet in config.json: dat wordt overschreven)."""
    pin = os.environ.get("UPDATE_PIN", "").strip()
    if not pin and (DATA_DIR / "update_pin").exists():
        pin = (DATA_DIR / "update_pin").read_text(encoding="utf-8").strip()
    return pin


def check_pin(body):
    """Beheeracties (updaten, bon verwijderen) vragen dezelfde PIN; na 5 foute pogingen een minuut wachten."""
    pin = update_pin()
    if not pin:
        raise ApiError(403, "Staat uit: zet een PIN in data/update_pin")
    if time.time() < PIN_FAILS["tot"]:
        raise ApiError(429, "Te veel foute pogingen, wacht even")
    if not hmac.compare_digest(clean_str(body.get("pin"), 100).encode(), pin.encode()):
        PIN_FAILS["n"] += 1
        if PIN_FAILS["n"] >= 5:
            PIN_FAILS.update(n=0, tot=time.time() + 60)
        raise ApiError(403, "Onjuiste PIN")
    PIN_FAILS["n"] = 0


def api_delete_form(form_id, body):
    """Verplaatst het formulier naar data/verwijderd/ (terug te zetten door het terug te kopieren)."""
    check_pin(body)
    with LOCK:
        p = form_path(form_id)
        if not p.exists():
            raise ApiError(404, "Formulier niet gevonden")
        dest = DATA_DIR / "verwijderd"
        dest.mkdir(parents=True, exist_ok=True)
        os.replace(p, dest / f"{form_id}_{datetime.now():%Y%m%d-%H%M%S}.json")
    return {"verwijderd": form_id}


def api_update(body):
    check_pin(body)
    if not UPDATE_LOCK.acquire(blocking=False):
        raise ApiError(409, "Er loopt al een update")
    try:
        code, branch = git("rev-parse", "--abbrev-ref", "HEAD")
        if code != 0 or branch != "main":
            raise ApiError(409, f"Updaten kan alleen op de branch main (nu: {branch or 'onbekend'})")
        if git("status", "--porcelain", "--untracked-files=no")[1]:
            raise ApiError(409, "Er staan lokale wijzigingen op de server; die moeten eerst weg")
        old = git("rev-parse", "HEAD")[1]
        code, out = git("pull", "--ff-only", timeout=120)
        if code != 0:
            raise ApiError(502, "git pull mislukt: " + out[-500:])
        new = git("rev-parse", "HEAD")[1]
        if new == old:
            return {"bijgewerkt": False, "versie": RUNNING_VERSION, "bericht": "Al up-to-date"}

        def rollback(reason):
            git("reset", "--hard", old)
            raise ApiError(500, f"Update mislukt, teruggezet naar de vorige versie. {reason}"[:600])

        pip = subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", "requirements.txt"],
                             cwd=ROOT, capture_output=True, text=True, timeout=300)
        if pip.returncode != 0:
            rollback("pip: " + (pip.stdout + pip.stderr).strip()[-400:])
        # proefimport: een syntaxfout of kapotte config in de nieuwe versie komt hier naar boven
        check = subprocess.run([sys.executable, "-c", "import server"], cwd=ROOT, capture_output=True, text=True, timeout=60)
        if check.returncode != 0:
            rollback("Controle: " + check.stderr.strip()[-400:])

        def restart():
            time.sleep(0.5)  # laat het antwoord eerst weggaan
            with LOCK:  # wacht tot een lopende opslag klaar is
                os._exit(UPDATE_EXIT_CODE)

        threading.Thread(target=restart, daemon=True).start()
        return {"bijgewerkt": True, "versie": git_version(), "bericht": "Bijgewerkt, de server herstart"}
    finally:
        UPDATE_LOCK.release()


# ---------------------------------------------------------------- Excel export

def xlsx_bytes(wb):
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def to_number(text):
    try:
        return float(str(text).replace(",", "."))
    except ValueError:
        return text


def lijst_label(lijst):
    return lijst.get("kop") or lijst["veld_label"]


def lijst_rows(station, sec):
    """Rijen van de lek-/foutenlijst; bij 'alleen_bij' alleen als het resultaat daarmee overeenkomt."""
    lijst = station.get("lijst")
    if not lijst:
        return []
    if lijst.get("alleen_bij") and sec.get("resultaat") != lijst["alleen_bij"]:
        return []
    return [r for r in sec.get("lijst", []) if r["omschrijving"] or r["opgelost"]]


def mark(v):
    return {"ok": "✓", "fout": "✗"}.get(v, "")


def fmt_dt(v):
    try:
        return datetime.fromisoformat(v).strftime("%d-%m-%Y %H:%M") if v else ""
    except ValueError:
        return v or ""


def export_form(form):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "Productieformulier"
    bold = Font(bold=True)
    head = PatternFill("solid", fgColor="DDE6F0")
    ws.append(["Deal nummer:", form["dealnummer"], "Volgnummer:", form.get("volgnummer", ""),
               "Productieweek:", form["productieweek"], "Code van de kuip:", form["kuipcode"]])
    for c in ws[1]:
        c.font = bold
    for s in STATIONS:
        sec = form["stations"].get(str(s["nummer"]), empty_section(s))
        ws.append([])
        ws.append([f"Station {s['nummer']}", ", ".join(s["taken"])])
        for c in ws[ws.max_row]:
            c.font = bold
            c.fill = head
        ws.append(["Naam:", sec["naam"], "Tijd (min):", to_number(sec["tijd"]),
                   s["datumtijd_label"] + ":", fmt_dt(sec["datumtijd"])])
        for g in s["groepen"]:
            ws.append([g["titel"]])
            ws[ws.max_row][0].font = bold
            for c in g["checks"]:
                ws.append(["", c["label"], mark(sec["checks"].get(c["id"]))])
        if s.get("eindcontrole"):
            ws.append([s["eindcontrole"]["titel"]])
            ws[ws.max_row][0].font = bold
            last = None
            for titel, q, answer in ec_rows(s, sec):
                if titel != last:
                    ws.append([titel])
                    ws[ws.max_row][0].font = bold
                    last = titel
                ws.append(["", q["label"], answer])
        if s.get("lijst"):
            rows = lijst_rows(s, sec)
            if rows:
                ws.append([lijst_label(s["lijst"]) + ":", s["lijst"]["veld_label"], "Opgelost?"])
                ws[ws.max_row][0].font = bold
                for r in rows:
                    ws.append(["", r["omschrijving"], mark(r["opgelost"])])
        if s.get("resultaat"):
            ws.append([s["resultaat"]["label"], sec.get("resultaat", "")])
            ws[ws.max_row][0].font = bold
        ws.append(["Opmerkingen:", sec["opmerkingen"]])
        ws[ws.max_row][1].alignment = Alignment(wrap_text=True, vertical="top")
    ws.column_dimensions["A"].width = 22
    ws.column_dimensions["B"].width = 60
    for col in "CDEF":
        ws.column_dimensions[col].width = 22
    return xlsx_bytes(wb)


def export_overview(forms):
    """One row per form, one column per field: handy for filtering / pivots in Excel."""
    from openpyxl import Workbook
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Overzicht"
    header = ["Dealnummer", "Volgnummer", "Productieweek", "Kuipcode", "Huidig station", "Aangemaakt", "Gewijzigd"]
    for s in STATIONS:
        p = f"S{s['nummer']} "
        header += [p + "naam", p + "tijd (min)", p + s["datumtijd_label"].lower(), p + "afgerond"]
        for g in s["groepen"]:
            header += [f"{p}{c['label']}" for c in g["checks"]]
        header += [f"{p}{t}: {q['label']}" for t, q in ec_questions(s)]
        if s.get("resultaat"):
            header.append(p + s["resultaat"]["label"])
        if s.get("lijst"):
            header.append(p + lijst_label(s["lijst"]))
        header.append(p + "opmerkingen")
    ws.append(header)
    for c in ws[1]:
        c.font = Font(bold=True)
    for f in sorted(forms, key=lambda f: f.get("aangemaakt", "")):
        cur = f["huidig_station"]
        row = [f["dealnummer"], f.get("volgnummer", ""), f["productieweek"], f["kuipcode"],
               "Klaar" if cur == DONE else cur, fmt_dt(f["aangemaakt"]), fmt_dt(f["gewijzigd"])]
        for s in STATIONS:
            sec = f["stations"].get(str(s["nummer"]), empty_section(s))
            row += [sec["naam"], to_number(sec["tijd"]), fmt_dt(sec["datumtijd"]), fmt_dt(sec["afgerond"])]
            for g in s["groepen"]:
                row += [mark(sec["checks"].get(c["id"])) for c in g["checks"]]
            shown = {q["id"]: a for _, q, a in ec_rows(s, sec)}
            row += [shown.get(q["id"], "") for _, q in ec_questions(s)]
            if s.get("resultaat"):
                row.append(sec.get("resultaat", ""))
            if s.get("lijst"):
                row.append("; ".join(
                    r["omschrijving"] + (f" (opgelost: {mark(r['opgelost'])})" if r["opgelost"] else "")
                    for r in lijst_rows(s, sec)))
            row.append(sec["opmerkingen"])
        ws.append(row)
    ws.freeze_panes = "E2"
    for i in range(1, len(header) + 1):
        ws.column_dimensions[get_column_letter(i)].width = 18
    return xlsx_bytes(wb)


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "Productieformulier"

    def log_message(self, fmt, *args):
        pass  # keep the console quiet

    # -- helpers
    def send_bytes(self, status, body, ctype, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data, status=200):
        self.send_bytes(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), MIME[".json"])

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1_000_000:
            raise ApiError(413, "Te groot")
        if not length:
            return {}
        try:
            data = json.loads(self.rfile.read(length))
        except ValueError:
            raise ApiError(400, "Ongeldige JSON")
        if not isinstance(data, dict):
            raise ApiError(400, "Verwacht een JSON-object")
        return data

    def dispatch(self, method):
        path = urlparse(self.path).path
        try:
            if path.startswith("/api/"):
                self.handle_api(method, [unquote(p) for p in path[5:].strip("/").split("/")])
            elif method == "GET":
                self.serve_static(path)
            else:
                raise ApiError(405, "Niet toegestaan")
        except ApiError as e:
            self.send_json({"fout": e.message}, e.status)
        except Exception as e:  # noqa: BLE001 - never kill the server on one bad request
            self.send_json({"fout": f"Interne fout: {e}"}, 500)

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def handle_api(self, method, p):
        if p == ["stations"] and method == "GET":
            return self.send_json({"stations": STATIONS, "klaar": DONE})
        if p == ["version"] and method == "GET":
            return self.send_json({"versie": RUNNING_VERSION})
        if p == ["update"] and method == "POST":
            return self.send_json(api_update(self.read_body()))
        if p == ["config"]:
            if method == "GET":
                return self.send_json(load_config())
            if method == "PUT":
                return self.send_json(api_save_config(self.read_body()))
        if p == ["export.xlsx"] and method == "GET":
            return self.send_bytes(200, export_overview(list_forms()), XLSX, {
                "Content-Disposition": f'attachment; filename="Productieformulieren-{datetime.now():%Y-%m-%d}.xlsx"'})
        if p == ["forms"]:
            if method == "GET":
                return self.send_json({"formulieren": [
                    {k: f.get(k, "") for k in ("id", "dealnummer", "volgnummer", "productieweek", "kuipcode",
                                               "huidig_station", "aangemaakt", "gewijzigd")}
                    for f in list_forms()]})
            if method == "POST":
                return self.send_json(api_create_form(self.read_body()), 201)
        if len(p) >= 2 and p[0] == "forms":
            fid = p[1]
            rest = p[2:]
            if not rest and method == "GET":
                return self.send_json(load_form(fid))
            if rest == ["verwijderen"] and method == "POST":
                return self.send_json(api_delete_form(fid, self.read_body()))
            if rest == ["header"] and method == "PUT":
                return self.send_json(api_save_header(fid, self.read_body()))
            if rest == ["export.xlsx"] and method == "GET":
                return self.send_bytes(200, export_form(load_form(fid)), XLSX, {
                    "Content-Disposition": f'attachment; filename="Productieformulier-{fid}.xlsx"'})
            if len(rest) >= 2 and rest[0] == "stations" and rest[1].isdigit():
                n = int(rest[1])
                if len(rest) == 2 and method == "PUT":
                    return self.send_json(api_save_section(fid, n, self.read_body()))
                if rest[2:] == ["afronden"] and method == "POST":
                    return self.send_json(api_finish_section(fid, n))
        raise ApiError(404, "Niet gevonden")

    def serve_static(self, path):
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        target = (WEB_DIR / rel).resolve()
        if WEB_DIR not in target.parents or not target.is_file():
            raise ApiError(404, "Niet gevonden")
        self.send_bytes(200, target.read_bytes(), MIME.get(target.suffix, "application/octet-stream"))


def main():
    FORMS_DIR.mkdir(parents=True, exist_ok=True)
    port = int(os.environ.get("PORT", 8000))
    httpd = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Productieformulier draait op http://0.0.0.0:{port}  (data: {DATA_DIR})")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
