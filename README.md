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

De eindcontrole (onderdeel van station 5, vervangt het Google Formulier "Eindcontrole Ducktubs") staat in
`config/eindcontrole.json`: secties met vragen (`keuze` of `tekst`). Met `toon_als` verschijnt een vraag pas bij
een bepaald antwoord op een eerdere vraag; `meldingen` toont een rode instructie bij een antwoord en `fout` kleurt
een antwoord rood. Alle getoonde vragen moeten beantwoord zijn voordat station 5 kan worden afgerond.
