import { getMeasurements } from '../../database/brewSessions/measurements.ts';
import { getBrewSession, listBrewSessions, type BrewSession as Sessie } from '../../database/brewSessions/queries.ts';
import { getLaatsteStatus } from '../../mqtt/brouwStatus.ts';
import { getLaatsteMelding } from '../../mqtt/melding.ts';
import { createRoutes, HttpFout } from '../openapi/route.ts';
import { runBrewSession, stuurSessieOpdracht } from './run.ts';
import {
  BrewSession,
  BrewSessionCommandResult,
  BrewSessionDetail,
  BrewSessionList,
  BrewSessionParams,
  BrewSessionQuery,
  MeasurementList,
  MeasurementQuery,
  RunBrewSessionResult,
  StartBrewSessionInput,
} from './schemas.ts';
import { startBrewSession } from './start.ts';

export const brewSessions = createRoutes('/api/brew-sessions', 'brouwsessies');

// Voegt de laatste melding en toestand van de ketel toe, alleen bij een sessie die nog loopt (gestart of bezig).
function metMelding(sessie: Sessie) {
  const loopt = (sessie.status === 'gestart' || sessie.status === 'bezig') && sessie.mac !== null;
  const last_message = loopt ? (getLaatsteMelding(sessie.mac!) ?? null) : null;
  const live_status = loopt ? (getLaatsteStatus(sessie.mac!) ?? null) : null;
  return { ...sessie, recipe_snapshot: sessie.recipe_snapshot as Record<string, unknown>, last_message, live_status };
}

brewSessions.route({
  method: 'get',
  path: '/',
  summary: 'Alle brouwsessies',
  description:
    'De bewaarde brouwsessies, recentste eerst. Met ?status= alleen die met die status (bv. bezig), met ?mac= alleen die ' +
    'van één installatie; samen geeft ?mac=…&status=bezig de sessie die nu op die installatie loopt.',
  query: BrewSessionQuery,
  response: BrewSessionList,
  responseDescription: 'De sessies; een lege lijst als er geen zijn',
  handler: ({ query }) => listBrewSessions(query).map(metMelding),
});

brewSessions.route({
  method: 'get',
  path: '/:id',
  summary: 'Eén brouwsessie',
  description:
    'De sessie met het geschaalde recept zoals het gepusht werd (recipe_snapshot), haar status, of ze gepauzeerd is, ' +
    'de installatie (mac), wat de ketel nu meldt (last_message, zolang de sessie loopt) en na afloop het verslag van ' +
    'de ketel (report). Nieuwe meldingen live volgen via /api/events (brouw.melding).',
  params: BrewSessionParams,
  response: BrewSessionDetail,
  responseDescription: 'De brouwsessie',
  errors: { 404: 'Er bestaat geen brouwsessie met dit id' },
  handler: ({ params }) => {
    const sessie = getBrewSession(params.id);
    if (!sessie) throw new HttpFout(404, `brouwsessie ${params.id} niet gevonden`);
    return metMelding(sessie);
  },
});

brewSessions.route({
  method: 'get',
  path: '/:id/measurements',
  summary: 'Metingen van een brouwsessie',
  description:
    'De metingen (brouwer/<mac>/sensor/<naam>) die binnenkwamen terwijl de sessie op haar installatie liep, in volgorde ' +
    'van tijd, bv. voor een grafiek. Met ?sensor= alleen die van één sensor. Een sessie zonder metingen, of een sensor ' +
    'zonder metingen, geeft een lege lijst.',
  params: BrewSessionParams,
  query: MeasurementQuery,
  response: MeasurementList,
  responseDescription: 'De metingen, oudste eerst',
  errors: { 404: 'Er bestaat geen brouwsessie met dit id (ze kan uit de historiek gevallen zijn)' },
  handler: ({ params, query }) => {
    if (!getBrewSession(params.id)) throw new HttpFout(404, `brouwsessie ${params.id} niet gevonden`);
    return getMeasurements(params.id, query.sensor);
  },
});

brewSessions.route({
  method: 'post',
  path: '/',
  summary: 'Brouwsessie aanmaken en het recept pushen naar een installatie',
  description:
    'Schaalt alle hoeveelheden van het recept (mout, hop, extra\'s, water) met volume_l / base_volume_l, bewaart een kopie ' +
    'van het geschaalde recept bij de sessie en stuurt het volledige geschaalde recept (ook maisch-, kook- en vergistingsschema) ' +
    'met de session_id naar de gekozen installatie op brouwer/<mac>/cmd/recept (QoS 2). Het antwoord komt pas als de installatie ' +
    'bevestigt op brouwer/<mac>/ack, of na 10 seconden; lukt dat niet, dan krijgt de sessie de status mislukt. ' +
    'Beginnen gebeurt apart, met POST /api/brew-sessions/{id}/start.',
  body: StartBrewSessionInput,
  status: 201,
  response: BrewSession,
  responseDescription: 'De sessie is gestart: de installatie heeft het recept geladen',
  errors: {
    404: 'Er bestaat geen recept met dit id of geen installatie met deze mac',
    409: 'Er loopt al een brouwsessie op deze installatie (meldt de ketel "stop", dan wordt die oude sessie afgesloten en is er geen 409)',
    502: 'De installatie antwoordde dat het recept niet geladen kon worden; de sessie is mislukt',
    503: 'De installatie is offline of kent de opdracht recept niet (er is niets verstuurd), of er is geen verbinding met de MQTT-broker (de sessie is mislukt)',
    504: 'De installatie bevestigde niet binnen 10 seconden; de sessie is mislukt',
  },
  handler: ({ body }) => startBrewSession(body),
});

brewSessions.route({
  method: 'post',
  path: '/:id/start',
  summary: 'Brouwsessie laten beginnen',
  description:
    'Stuurt de installatie van de sessie (de mac uit het pushen) de opdracht start op brouwer/<mac>/cmd/start (QoS 1), ' +
    'als {"message_id", "data": {}}. Na haar ack krijgt de sessie de status bezig. Weigert ze of antwoordt ze ' +
    'niet binnen 10 seconden, dan blijft de sessie gestart en kan het opnieuw.',
  params: BrewSessionParams,
  response: RunBrewSessionResult,
  responseDescription: 'De installatie is begonnen; de sessie is bezig',
  errors: {
    404: 'Er bestaat geen brouwsessie met dit id',
    409: 'De sessie heeft niet de status gestart (al bezig, klaar of mislukt) of hoort bij geen installatie',
    502: 'De installatie antwoordde dat ze niet kon beginnen',
    503: 'De installatie is offline, onbekend of kent de opdracht start niet, of er is geen verbinding met de MQTT-broker',
    504: 'De installatie bevestigde niet binnen 10 seconden',
  },
  handler: ({ params }) => runBrewSession(params.id),
});

// Besturen tijdens het brouwen: zelfde verloop als /start, met een andere opdracht en andere voorwaarden.
const besturing = [
  {
    command: 'next',
    summary: 'Naar de volgende stap',
    wat:
      'de opdracht next: het scherm doet de volgende stap van waar het staat (receptoverzicht: start; popup ' +
      '"voeg mout toe": mout toegevoegd; maischen: rest van de stap overslaan; spoelen: start koken; hop-popup: ' +
      'hop toegevoegd; SG/pH: overslaan). Wat er gebeurde, volgt als melding (brouw.melding)',
    voorwaarde: 'De sessie moet gestart zijn, of bezig en niet gepauzeerd.',
    responseDescription: 'Het scherm heeft de volgende stap uitgevoerd',
    conflict: 'De sessie is klaar of mislukt, is gepauzeerd, of hoort bij geen installatie',
  },
  {
    command: 'pause',
    summary: 'Brouwsessie pauzeren',
    wat: 'de opdracht pause: de installatie houdt de huidige stap aan. Na de ack is paused true; de status blijft bezig',
    voorwaarde: 'De sessie moet bezig zijn en niet al gepauzeerd.',
    responseDescription: 'De installatie is gepauzeerd',
    conflict: 'De sessie is niet bezig, is al gepauzeerd, of hoort bij geen installatie',
  },
  {
    command: 'resume',
    summary: 'Gepauzeerde brouwsessie laten verdergaan',
    wat: 'de opdracht resume: de installatie gaat verder waar ze pauzeerde. Na de ack is paused false',
    voorwaarde: 'De sessie moet bezig en gepauzeerd zijn.',
    responseDescription: 'De installatie gaat verder',
    conflict: 'De sessie is niet gepauzeerd, niet bezig, of hoort bij geen installatie',
  },
  {
    command: 'stop',
    summary: 'Brouwsessie stoppen of annuleren',
    wat:
      'de opdracht stop: tijdens het brouwen stopt het scherm de sessie (met verslag, afgebroken: true); op het ' +
      'receptoverzicht annuleert het. Na de ack is de sessie mislukt',
    voorwaarde: 'De sessie moet gestart of bezig zijn.',
    responseDescription: 'De sessie is gestopt',
    conflict: 'De sessie is al klaar of mislukt, of hoort bij geen installatie',
  },
] as const;

for (const b of besturing) {
  brewSessions.route({
    method: 'post',
    path: `/:id/${b.command}`,
    summary: b.summary,
    description:
      `Stuurt de installatie van de sessie ${b.wat}. Het bericht gaat naar brouwer/<mac>/cmd/${b.command} (QoS 1), als ` +
      `{"message_id", "data": {}}. ${b.voorwaarde} Weigert de installatie of antwoordt ze niet binnen ` +
      '10 seconden, dan verandert er niets en kan het opnieuw.',
    params: BrewSessionParams,
    response: BrewSessionCommandResult,
    responseDescription: b.responseDescription,
    errors: {
      404: 'Er bestaat geen brouwsessie met dit id',
      409: b.conflict,
      502: `De installatie antwoordde dat ze ${b.command} niet kon uitvoeren`,
      503: `De installatie is offline, onbekend of kent de opdracht ${b.command} niet, of er is geen verbinding met de MQTT-broker`,
      504: 'De installatie bevestigde niet binnen 10 seconden',
    },
    handler: ({ params }) => stuurSessieOpdracht(params.id, b.command),
  });
}
