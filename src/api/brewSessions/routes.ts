import { createRoutes } from '../openapi/route.ts';
import { runBrewSession } from './run.ts';
import { BrewSession, BrewSessionParams, RunBrewSessionResult, StartBrewSessionInput } from './schemas.ts';
import { startBrewSession } from './start.ts';

export const brewSessions = createRoutes('/api/brew-sessions', 'brouwsessies');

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
    409: 'Er loopt al een brouwsessie op deze installatie',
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
    'als {"message_id", "data": {"session_id"}}. Na haar ack krijgt de sessie de status bezig. Weigert ze of antwoordt ze ' +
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
