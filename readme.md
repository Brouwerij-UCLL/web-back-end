# web-back-end

Korte beschrijving van de applicatie.

## Vereisten

- [Node.js](https://nodejs.org/) 24 of hoger (nodig voor de ingebouwde SQLite en TypeScript-ondersteuning)
- npm (komt mee met Node.js)

Controleer met:

```bash
node -v
npm -v
```

## Installatie

```bash
git clone https://github.com/Brouwerij-UCLL/web-back-end.git
cd web-back-end
npm install
```

Maak een `.env`-bestand aan op basis van het voorbeeld en vul de waarden in:

Windows (PowerShell):

```powershell
Copy-Item .env.example .env
```

Windows (cmd):

```cmd
copy .env.example .env
```

macOS / Linux:

```bash
cp .env.example .env
```

## Mappenstructuur

```
migrations/         SQL-migraties (001_..., 002_...)
src/
  server.ts         lokaal startpunt: MQTT en webserver starten
  app.ts            de Express-app: migraties, middleware en routers (startpunt op Vercel)
  config.ts         instellingen uit .env (PORT, DATABASE_FILE, MQTT_*, CORS_ORIGINS, MAX_VOLUME_LITER)
  api/              REST-endpoints
    index.ts        lijst van alle groepen endpoints
    docs.ts         Swagger UI op /api/docs
    health.ts       /health/db
    openapi/        validatie en documentatie van endpoints (createRoutes)
    recepten/       één map per onderdeel
      routes.ts     de endpoints van /api/recipes
      schemas.ts    schema's van invoer en antwoorden, met voorbeelden
    ingredients/
      routes.ts     de endpoints van /api/ingredients
      schemas.ts    schema's van invoer en antwoorden
    hops/
      routes.ts     de endpoints van /api/hops
      schemas.ts    schema's van invoer en antwoorden
    extras/
      routes.ts     de endpoints van /api/extras
      schemas.ts    schema's van invoer en antwoorden
  database/         alles rond SQLite
    db.ts           de databaseverbinding
    migrate.ts      voert de migraties uit
    recepten/       één map per onderdeel, zoals in api/
      queries.ts    de queries op de recepten-tabellen
    ingredients/
      queries.ts    de queries op de catalogus ingredients
    hops/
      queries.ts    de queries op de catalogus hops
    extras/
      queries.ts    de queries op de catalogus extra_ingredients
  mqtt/             verbinding met de MQTT-broker
    client.ts       verbinden en abonneren
    topics.ts       de topics en het ontleden ervan
    handlers.ts     verwerken van binnenkomende berichten
```

- Nieuw onderdeel: maak een map in `src/api/` met een `routes.ts` en `schemas.ts` (zoals `recepten/`), maak de groep met `createRoutes` en voeg ze toe aan `src/api/index.ts`.
- Namen: paden, queryparameters en JSON-velden van nieuwe endpoints zijn Engels (bv. `/api/ingredients`, `name`); beschrijvingen en foutmeldingen blijven Nederlands.
- Queries: zet ze in `src/database/` in een map met dezelfde naam als in `src/api/` (zoals `recepten/queries.ts`), zodat routes en MQTT-handlers dezelfde functies gebruiken.
- Nieuw MQTT-topic: voeg het toe in `src/mqtt/topics.ts` en verwerk het in `src/mqtt/handlers.ts`.

## API-documentatie

De documentatie wordt automatisch gegenereerd uit de code:

- Swagger UI: [http://localhost:3000/api/docs](http://localhost:3000/api/docs)
- OpenAPI 3-specificatie: [http://localhost:3000/api/docs/openapi.json](http://localhost:3000/api/docs/openapi.json)

Elk endpoint wordt gedefinieerd met `route(...)` van een groep uit `createRoutes`. Die ene definitie bepaalt zowel de documentatie als het gedrag:

```ts
recepten.route({
  method: 'get',
  path: '/:id',
  summary: 'Eén recept',
  params: ReceptIdParams,      // wordt gevalideerd; ongeldig geeft 400
  response: Recept,            // het antwoord wordt hiertegen gecontroleerd
  responseDescription: 'Het recept',
  errors: { 404: 'Er bestaat geen recept met dit id' },
  // auth: true,               // vereist een JWT-token (Authorization: Bearer ...)
  handler: ({ params }) => {
    const recept = getRecept(params.id);
    if (!recept) throw new HttpFout(404, `recept ${params.id} niet gevonden`);
    return recept;
  },
});
```

- **Schema's** staan per onderdeel in `schemas.ts` en worden gemaakt met [Zod](https://zod.dev). Geef elk schema van invoer en antwoord een voorbeeld met `.meta({ example: ... })`.
- **Fouten** gooi je met `throw new HttpFout(status, 'boodschap')`. Elk foutantwoord heeft het formaat `{"fout": "..."}`.
- **Klopt altijd:** wijkt het antwoord van een handler af van het schema, dan geeft de back-end een 500 in plaats van ongedocumenteerde data.
- **Controle:** `npm test` controleert dat elk endpoint een beschrijving, groep, voorbeelden en het gedeelde foutschema heeft, en roept elk GET-endpoint aan met de voorbeeldwaarden.

## MQTT-broker

De back-end, ketel en kast communiceren via een [Mosquitto](https://mosquitto.org)-broker. Mosquitto ondersteunt MQTT 3.1, 3.1.1 én 5.0 tegelijk, dus elke client mag zijn eigen versie gebruiken (ESP32/PubSubClient op 3.1.1, MQTTX op 5.0). De back-end verbindt met `MQTT_URL` (standaard `mqtt://localhost:1883`).

**Lokaal (Windows)**

1. Installeer Mosquitto: `winget install EclipseFoundation.Mosquitto` of de installer van [mosquitto.org/download](https://mosquitto.org/download/). Het draait daarna als Windows-dienst op poort 1883.
2. Standaard aanvaardt Mosquitto alleen verbindingen van de eigen pc. Moeten toestellen in het netwerk verbinden, voeg dan in `C:\Program Files\mosquitto\mosquitto.conf` toe:
   ```
   listener 1883 0.0.0.0
   allow_anonymous true
   ```
   en herstart de dienst (`Restart-Service mosquitto` als administrator).
3. `npm start`: de back-end verbindt met `mqtt://localhost:1883`.

**Login aanzetten**

Maak een wachtwoordbestand met `mosquitto_passwd -c <bestand> <gebruiker>`, zet in `mosquitto.conf` `allow_anonymous false` en `password_file <bestand>`, en vul dezelfde gebruiker in `MQTT_USERNAME` en `MQTT_PASSWORD` in `.env` in.

**Server**

De Proxmox-installatie in [Brouwerij-UCLL/brouwapp-deploy](https://github.com/Brouwerij-UCLL/brouwapp-deploy) installeert Mosquitto naast de back-end en maakt de login automatisch aan uit `MQTT_USERNAME` en `MQTT_PASSWORD`.

- Adres voor de toestellen: het IP-adres van de pc of server met Mosquitto, poort 1883.
- Op Vercel draait geen broker: de toestellen hebben een server nodig die blijft aanstaan.

### Dubbele toestelnamen

Twee toestellen met dezelfde naam (uit hun `info`) staan nooit naast elkaar in de lijst:

- Is minstens één ervan online, dan worden de **offline** toestellen met die naam opgeruimd: weg uit de database, `device.removed` via `/api/events`, en hun retained `info`, `status` en actuatortoestanden worden gewist op de broker. Meldt zo'n toestel zich later opnieuw aan, dan komt het gewoon terug.
- Zijn er meerdere online (of allemaal offline), dan krijgt het tweede een cijfer: `Brouwketel 1 2`, `Brouwketel 1 3`, … Het toestel dat online is en het langst gekend, houdt de naam zonder cijfer. Is de naam weer vrij, dan verdwijnt het cijfer.

Een nieuw toestel met een bezette naam krijgt meteen een cijfer; bij een statuswijziging worden de namen ook meteen herverdeeld. Het opruimen gebeurt 5 seconden na een `info`- of `status`-bericht (zodat bij het verbinden eerst alle retained statussen binnen zijn) en daarnaast elke 5 minuten.

### Recept naar een toestel

`POST /api/devices/{mac}/recipe` met `{"recipe_id": 1}` stuurt het volledige recept (zoals `GET /api/recipes/{id}`, dus met maischema, hop, water en vergistingsschema) naar dat ene toestel: `brouwer/<mac>/cmd/recept`, QoS 2, als `{"message_id": "…", "data": {…recept…}}`. Het MAC-adres in het pad bepaalt voor wie het recept is, bv. de brouwketel of de vergistingsketel.

`POST /api/devices/{mac}/cmd/send/{cmd}` stuurt een willekeurige opdracht naar dat ene toestel: `brouwer/<mac>/cmd/<cmd>`, QoS 1, als `{"message_id": "…", "data": {…body…}}`. De JSON-body is de inhoud van de opdracht (zonder body is `data` `{}`). Er wordt niet gecontroleerd of de opdracht in de `commands` van het toestel staat. Antwoorden: `200` na de `ack`, `404` (onbekend toestel), `409` (offline), `502` (toestel weigerde), `503` (geen broker), `504` (geen ack binnen 10 s).

Het toestel bevestigt op `brouwer/<mac>/ack` met `{"message_id": "…", "ok": true}`, of `{"message_id": "…", "ok": false, "fout": "…"}`. Het endpoint wacht daarop en antwoordt `200` (geladen), `502` (toestel weigerde), `504` (geen ack binnen 10 s), `409` (toestel offline of `recept` staat niet in zijn `commands`) of `503` (geen verbinding met de broker).

### Brouwsessie laten beginnen

Pushen en beginnen zijn twee aparte stappen:

1. **Recept pushen:** `POST /api/brew-sessions` met `{"recipe_id": 1, "volume_l": 25, "mac": "3c0f02d73ff4"}`. De installatie met die mac krijgt het volledige geschaalde recept (water, mout, hop, extra's, maisch-, kook- en vergistingsschema) met de `session_id` op `brouwer/<mac>/cmd/recept` (QoS 2). Na haar `ack` is de sessie `gestart` (`201`). Per installatie loopt er hoogstens één sessie (`409`). Een onbekende installatie geeft `404`; offline of zonder `recept` in haar `commands` geeft `503`. Bevestigt ze niet of weigert ze (`504`/`502`), dan is de sessie `mislukt`.
2. **Beginnen:** `POST /api/brew-sessions/{id}/start` (zonder body) stuurt `{"message_id": "…", "data": {}}` naar `brouwer/<mac>/cmd/start` (QoS 1) van de installatie van die sessie. Na haar `ack` is de sessie `bezig` (`200`). Antwoorden: `404` (onbekende sessie), `409` (sessie is niet `gestart`), `502` (installatie weigerde), `503` (installatie offline of onbekend, `start` niet in haar `commands`, of geen verbinding met de broker), `504` (geen ack binnen 10 s). Bij `502` en `504` blijft de sessie `gestart`, zodat je opnieuw kan proberen.
3. **Besturen tijdens het brouwen** (zonder body): `POST /api/brew-sessions/{id}/next`, `/pause`, `/resume` en `/stop`. Ze sturen `{"message_id": "…", "data": {}}` naar `brouwer/<mac>/cmd/next`, `cmd/pause`, `cmd/resume` of `cmd/stop` (QoS 1). Het **scherm van de ketel beslist** wat er gebeurt: `next` doet de volgende stap van waar het scherm staat (receptoverzicht: start; popup "voeg mout toe": mout toegevoegd; maischen: rest van de stap overslaan; spoelen: start koken; hop-popup: hop toegevoegd; SG/pH: overslaan), en het scherm kan weigeren met een reden (`502`, bv. "de ketel warmt nog op voor stap 1"). Na de `ack` geeft het antwoord `{"id", "command", "status", "paused", "mac", "message_id"}`. Wanneer mag het (anders `409`): `next` bij een sessie die `gestart` is, of `bezig` en niet gepauzeerd; `pause` bij `bezig` en niet gepauzeerd; `resume` bij een gepauzeerde; `stop` bij `gestart` of `bezig` (daarna `mislukt`; op het receptoverzicht is het annuleren). Verder dezelfde fouten als bij beginnen. De installatie moet de opdrachten in haar `commands` zetten (volgens de afspraak: `recept, start, next, pause, resume, stop`).

Sessies opvragen: `GET /api/brew-sessions` (recentste eerst, met `?status=` en/of `?mac=`; bv. `?mac=3c0f02d73ff4&status=bezig` voor de sessie die nu op die installatie loopt) en `GET /api/brew-sessions/{id}`. Beide tonen het geschaalde recept, de status, `paused`, de installatie en na afloop het verslag van de ketel.

**Historiek** (groep `historiek` in Swagger): per recept worden de 5 laatste brouwsessies met het verslag van de ketel bewaard; oudere vallen weg, samen met hun opmerkingen.

- `GET /api/history`: de 5 laatst opgeslagen brouwsessies over alle recepten heen, recentste eerst, met `recipe_name` en `comments`.
- `GET /api/recipes/{id}/brew-sessions`: de historiek van één recept.
- `POST /api/history/{id}/comments` met `{"text": "..."}` (1 tot 1000 tekens): opmerking plaatsen (`201`). Een sessie kan meerdere opmerkingen hebben, oudste eerst.
- `DELETE /api/history/{id}/comments/{commentId}`: opmerking verwijderen (`204`), alleen via haar eigen sessie (anders `404`).

De ketel stuurt twee soorten berichten tijdens het brouwen (zie *Brouwketel – MQTT voor de webapp*):

- **Meldingen** op `brouwer/<mac>/brouw/melding` (QoS 1, niet retained): **elke melding één keer**, wat er gebeurd is, ook als iemand op het scherm zelf drukt. `{"nr": 1234, "naam": "hop_alarm", "hop": "Cascade"}`, met per soort extra velden: `recept_ok`, `recept_fout` (reden), `start`, `start_fout` (reden), `mout_toevoegen`, `mout_toegevoegd`, `start_maischen`, `volgende_stap` (stap), `schema_gewijzigd`, `maischen_klaar`, `start_koken`, `hop_alarm` en `hop_toegevoegd` (hop, evt. extra), `koken_klaar`, `pauze`, `hervat`, `sg`/`ph` (stap of fase, en sg of ph), `sensorfout`, `stop`. `nr` dient alleen om dubbele te herkennen (het begint na een herstart van het scherm op een willekeurige waarde). De back-end stuurt **elke** melding live door als `brouw.melding`, **met alle extra velden**; alleen een exact dubbele (zelfde `nr` direct na elkaar, bv. een QoS 1-herhaling) wordt genegeerd. De laatste melding staat als `last_message` in de GET's zolang de sessie `gestart` of `bezig` is.
- **Toestand** op `brouwer/<mac>/brouw/status` (elke seconde, retained): `{"fase": "maischen", "stap": 2, "doel": 63, "rest": 754, "pauze": false}`; `fase` is `geen`, `maischen`, `spoelen` of `koken`, `rest` = resterende seconden van de stap of van het koken. Live als `brouw.status`, en de laatste als `live_status` in de GET's (zelfde voorwaarde als `last_message`). Tijdens een lopende sessie wordt elk statusbericht als JSON-gebeurtenis bewaard; een actieve fase zet een sessie met status `gestart` op `bezig`. Dit payloadformaat bevat geen signaal voor het afronden van de vergisting; `klaar` wordt daarom niet uit `brouw/status` afgeleid.

Meldingen zetten de lopende sessie op die installatie bij, want het scherm beslist: `start` → `bezig` (ook als er op het scherm gestart werd), `pauze`/`hervat` → `paused` true/false, `stop` → `mislukt` (ook een sessie die nog `gestart` is: annuleren op het receptoverzicht). Meldt de ketel nog `stop` als je een nieuw recept pusht, dan wordt een achtergebleven sessie afgesloten in plaats van `409`.

Het **verslag** (`brouwer/<mac>/brouw/verslag`, retained) bevat alleen de receptnaam, geen `session_id`. Het hoort bij de sessie die op die **installatie** loopt (anders bij een lopende sessie van dat recept zonder installatie, of het wordt een nieuwe afgesloten sessie). Omdat het retained is, komt na een herstart van de back-end het laatste verslag opnieuw; zo'n bewaarde kopie wordt genegeerd, zodat ze geen nieuwe sessie afsluit.

### Status van de back-end

De back-end volgt dezelfde verbindingsregels als de toestellen. Na het verbinden publiceert hij `brouwer/server/status` = `online` (retained, QoS 1); als last will staat daar `offline`. Bij een gewone stop (Ctrl+C, `systemctl stop/restart`) stuurt hij eerst zelf `offline`. Ketel en kast kunnen op dit topic abonneren om te weten of de back-end er is. Keepalive 30 s, client-id `brouwer-server-<willekeurig>`.

### Toestellen

Elk toestel gebruikt zijn MAC-adres als id: 12 hexadecimale tekens in kleine letters, zonder dubbelpunten, bv. `brouwer/a4cf12b3c8e0/…`.

- Bij het verbinden publiceert een toestel `brouwer/<mac>/info` (retained, JSON met `type`, `name`, `firmware`, `sensors`, `actuators` en `commands`) en `brouwer/<mac>/status` = `online` (retained). Als last will stelt het `brouwer/<mac>/status` = `offline` in (retained).
- De back-end bewaart elk toestel in de tabel `devices`; `GET /api/devices` en `GET /api/devices/{mac}` tonen ze met hun online-status.
- Een leeg retained bericht op `brouwer/<mac>/info` haalt een toestel definitief weg.
- Metingen komen binnen op `brouwer/<mac>/sensor/<naam>` (een getal met een punt, bv. `66.8`) en de toestand van een actuator op `brouwer/<mac>/actuator/<naam>/state` (bv. `on`, `off` of `40`). De back-end houdt per sensor en actuator alleen de laatste waarde bij (tabel `device_readings`); het toestel toont die als `value`/`state` met `updated_at`. De historiek per brouwsessie volgt nog (SCRUM-79).
- Foutmeldingen van een toestel komen op `brouwer/<mac>/fout`, als JSON `{"code", "message"}` of als platte tekst. Ze worden gelogd en live doorgestuurd, niet bewaard.
- Tijdens het brouwen meldt de ketel op `brouwer/<mac>/brouw/melding` wat er gebeurd is en op `brouwer/<mac>/brouw/status` elke seconde zijn toestand; zie *Brouwsessie laten beginnen*.
- Ongeldige berichten (geen MAC-adres, geen JSON, geen `type`, een meting die geen getal is) worden gelogd en genegeerd.

### Live updates (Server-Sent Events)

`GET /api/events` is een Server-Sent Events-stroom voor de front-end. Bij het verbinden komt eerst een `snapshot` met alle toestellen, daarna elke wijziging:

| Event | Data |
|---|---|
| `snapshot` | `{"devices": [...]}`, zoals `GET /api/devices` |
| `device.status` | `{"mac", "online", "last_seen"}` |
| `device.updated` | het volledige toestel, zoals `GET /api/devices/{mac}` |
| `device.removed` | `{"mac"}` |
| `meting` | `{"mac", "sensor", "value", "unit", "at"}` |
| `actuator.state` | `{"mac", "actuator", "state", "at"}` |
| `fout` | `{"mac", "code", "message", "at"}` |
| `brouw.melding` | `{"mac", "session_id", "nr", "naam", "at", …extra velden}`: elke melding van de ketel; `session_id` is de sessie die op die installatie loopt (of `null`) |
| `brouw.status` | `{"mac", "session_id", "fase", "stap", "doel", "rest", "pauze", "at"}`: ongeveer elke seconde |

Valt de verbinding weg, dan verbindt de browser na 3 s vanzelf opnieuw en krijgt hij een nieuwe snapshot. In Angular:

```ts
const bron = new EventSource(`${API_BASE_URL}/events`);
bron.addEventListener('snapshot', (e) => this.devices.set(JSON.parse(e.data).devices));
bron.addEventListener('device.status', (e) => {
  const { mac, online, last_seen } = JSON.parse(e.data);
  this.devices.update((lijst) => lijst.map((d) => (d.mac === mac ? { ...d, online, last_seen } : d)));
});
bron.addEventListener('meting', (e) => {
  const { mac, sensor, value, at } = JSON.parse(e.data);
  this.devices.update((lijst) =>
    lijst.map((d) =>
      d.mac === mac ? { ...d, sensors: d.sensors.map((s) => (s.name === sensor ? { ...s, value, updated_at: at } : s)) } : d,
    ),
  );
});
```

Op Vercel werkt dit niet: een serverless functie houdt geen verbinding open. De live updates hebben de back-end op een server nodig die blijft aanstaan.

## Database (SQLite)

De back-end gebruikt SQLite via de in Node ingebouwde module `node:sqlite`. Je hoeft niets apart te installeren of te starten; `npm start` en `npm run dev` openen de database automatisch.

- De database is één bestand: `./data/app.db` (aan te passen met `DATABASE_FILE` in `.env`). Het wordt niet mee gecommit.
- Database leegmaken: stop de app en verwijder de map `data`.
- Queries uitvoeren vanuit de code: `import { db } from '../database/db.ts'` en dan `db.prepare('SELECT ...').all()`.

Controleer de verbinding via [http://localhost:3000/health/db](http://localhost:3000/health/db).

### Datamodel recepten

Sinds migratie 003 gebruikt de database Engelse tabel- en kolomnamen. De API gebruikt ook Engelse veldnamen, dicht bij die kolommen (bv. `beer_style`, `amount_g`, `mash_schedule.steps[].temperature_c`); beschrijvingen en foutmeldingen zijn Nederlands.

| Tabel | Inhoud |
|---|---|
| `recipes` | naam, bierstijl, beschrijving, volume in liter (`recept_volume`), aanmaak- en wijzigingstijd |
| `ingredients`, `hops`, `extra_ingredients` | catalogi die recepten delen (een hop of mout bestaat één keer) |
| `recipe_ingredients` | vergistbare ingrediënten per recept, hoeveelheid in gram |
| `hop_additions` | hopgiften per recept: hoeveelheid en kooktijd; dezelfde hop kan meerdere keren |
| `recipe_extras` | extra ingrediënten per recept met toevoegmoment (`beslag` of `koken`) en kooktijd bij koken |
| `recipe_water` | maisch- en spoelwater in liter |
| `recipe_mash_steps`, `recipe_fermentation_steps` | maisch- en vergistingsstappen met temperatuur en duur |

## Starten

Development (herstart automatisch bij wijzigingen):

```bash
npm run dev
```

Productie:

```bash
npm start
```

De applicatie draait op [http://localhost:3000](http://localhost:3000), tenzij je een andere `PORT` instelt in `.env`.

### CORS

De API aanspreken vanuit een andere origin (bv. de Angular front-end) mag alleen voor de origins in `CORS_ORIGINS` in `.env`: een kommagescheiden lijst, standaard `http://localhost:4200,http://localhost,https://localhost`.

- Requests vanuit de back-end zelf (bv. "Try it out" in Swagger UI op `/api/docs`) zijn altijd toegelaten, ook op Vercel.
- Requests zonder `Origin`-header (curl, Postman, andere servers) werken altijd.
- Een onbekende origin krijgt `403` met `{"fout": "origin ... is niet toegelaten door CORS"}`.

Voor de gedeployde front-end zet je op Vercel bv.:

```
CORS_ORIGINS=http://localhost:4200,https://<front-end>.vercel.app
```

### Maximale capaciteit van de brouwketel

`MAX_VOLUME_LITER` in `.env` is de capaciteit van de brouwketel in liter, standaard `100` (`src/config.ts`). Het is de bovengrens voor elk volume dat de API aanvaardt:

- het volume van een recept (`recept_volume` bij `POST` en `PUT /api/recipes`);
- het maisch- en spoelwater (`mash_water_l`, `sparge_water_l`), zowel in het volledige recept als bij `PUT /api/recipes/{id}/water`;
- het volume van een brouwsessie, zodra die endpoints er zijn.

Een grotere waarde geeft `400` met het veld en de grens in de melding, bv. `{"fout": "Ongeldige request body: recept_volume: volume mag maximaal 100 liter zijn"}`. Swagger toont de ingestelde grens. In de code gebruik je altijd `config.maxVolumeLiter`, nooit een vast getal.

Is `MAX_VOLUME_LITER` geen getal groter dan 0 (bv. `0` of `veel`), dan start de back-end niet en meldt hij waarom. De waarde wordt bij het opstarten gelezen: herstart de back-end na een wijziging.

## Database-migraties

Het databaseschema staat in genummerde SQL-bestanden in de map `migrations/`, bijvoorbeeld `001_brouwerij_schema.sql`. Bij het opstarten voert de app alle bestanden uit die nog niet uitgevoerd zijn, in alfabetische volgorde, en houdt dat bij in de tabel `migrations`. De migraties draaien op dezelfde database als de rest van de app (`DATABASE_FILE`).

- Schema wijzigen: voeg een nieuw `.sql`-bestand toe met het volgende nummer.
- Pas een migratie die al gedeeld is nooit meer aan; maak een nieuwe.
- Mislukt een migratie, dan wordt ze teruggedraaid en start de app niet.
