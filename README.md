# Productieformulier

Webapp die het papieren productieformulier (5 stations) vervangt.

## Starten

    ./run.sh            # http://<ip-van-deze-computer>:8000

De Chromebooks openen dat adres in Chrome. Per Chromebook kies je rechtsboven het
station en je naam (wordt onthouden).

Opties (omgevingsvariabelen): `PORT` (standaard 8000), `DATA_DIR` (standaard `./data`).

## Waar staat de data?

- `data/forms/<deal>_<kuip>.json` – één bestand per formulier (leesbare JSON)
- `data/config.json` – de lijst met namen (beheer via "Config" in de app)

Back-up = de map `data/` kopiëren. Een formulier verwijderen kan in de app (knop "Verwijderen" op de bon, met PIN): het bestand wordt
  verplaatst naar `data/verwijderd/` en kan daar worden teruggehaald door het terug te kopiëren naar `data/forms/`.

## Aanpassen

De stations en checklistvragen staan in `config/stations.json`. Server herstarten na een wijziging.

De eindcontrole (onderdeel van station 5, vervangt het Google Formulier "Eindcontrole Ducktubs") staat in
`config/eindcontrole.json`: secties met vragen (`keuze` of `tekst`). Met `toon_als` verschijnt een vraag pas bij
een bepaald antwoord op een eerdere vraag; `meldingen` toont een rode instructie bij een antwoord en `fout` kleurt
een antwoord rood. Alle getoonde vragen moeten beantwoord zijn voordat station 5 kan worden afgerond.

Station 4 (Testen, vervangt het Google Formulier "Station 4 - Testen") werkt hetzelfde via `config/testen.json`.
Extra vraagtype `meerkeuze` (meerdere opties aanvinken, opgeslagen als "a, b") en een `intro` per sectie
(vaste tekst zonder vraag). Nieuwe vragenlijsten voeg je toe aan `VRAGENLIJSTEN` in `server.py`.

## Updaten vanuit de app

Config → "Software-update": haalt met `git pull --ff-only` de nieuwste versie van `main` op, installeert
`requirements.txt`, controleert of de nieuwe code start en herstart de server (exitcode 75; systemd moet
`Restart=on-failure` hebben). Bij een fout wordt teruggezet naar de vorige commit. Andere Chromebooks krijgen
binnen een minuut een melding "Er is een nieuwe versie".

De PIN (ook voor het verwijderen van een bon) staat in `data/update_pin` (alleen de cijfers) of in de omgevingsvariabele `UPDATE_PIN`. Zonder PIN staat
updaten uit. Updaten werkt alleen als op de server `main` is uitgecheckt en er geen lokale wijzigingen zijn.

## Vragen?

Je mag contact opnemen met de ICTer
