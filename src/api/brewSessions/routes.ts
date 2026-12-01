import { createRoutes } from '../openapi/route.ts';
import { BrewSession, StartBrewSessionInput } from './schemas.ts';
import { startBrewSession } from './start.ts';

export const brewSessions = createRoutes('/api/brew-sessions', 'brouwsessies');

brewSessions.route({
  method: 'post',
  path: '/',
  summary: 'Brouwsessie starten met een recept en een volume',
  description:
    'Schaalt alle hoeveelheden van het recept (mout, hop, extra\'s, water) met volume_l / base_volume_l, bewaart een kopie ' +
    'van het geschaalde recept bij de sessie en stuurt de brouwdag (water, mout, hop, extra\'s, maischschema) naar de ketel ' +
    'en het vergistingsschema naar de kast, elk op brouwer/<mac>/cmd/recept (QoS 2). Het antwoord komt pas als beide ' +
    'toestellen bevestigen op brouwer/<mac>/ack, of na 10 seconden. Lukt dat niet, dan krijgt de sessie de status mislukt.',
  body: StartBrewSessionInput,
  status: 201,
  response: BrewSession,
  responseDescription: 'De sessie is gestart: ketel en kast hebben hun deel van het recept geladen',
  errors: {
    404: 'Er bestaat geen recept met dit id',
    409: 'Er loopt al een brouwsessie',
    502: 'De ketel of de kast antwoordde dat het recept niet geladen kon worden; de sessie is mislukt',
    503: 'De ketel of de kast is offline of onbekend, of er is geen verbinding met de MQTT-broker; er is niets verstuurd',
    504: 'De ketel of de kast bevestigde niet binnen 10 seconden; de sessie is mislukt',
  },
  handler: ({ body }) => startBrewSession(body),
});
