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

Back-up = de map `data/` kopiëren. Een formulier verwijderen = het bestand verwijderen.

## Aanpassen

De stations en checklistvragen staan in `config/stations.json`. Server herstarten na een wijziging.
