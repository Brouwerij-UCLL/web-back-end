import { addComment, deleteComment, getComments } from '../../database/brewSessions/comments.ts';
import { BREW_SESSION_HISTORY, getBrewSession, getRecentBrewSessions } from '../../database/brewSessions/queries.ts';
import { createRoutes, HttpFout } from '../openapi/route.ts';
import {
  BrewSession,
  BrewSessionComment,
  BrewSessionIdParams,
  CommentInput,
  CommentParams,
  RecentBrewSessionList,
  StartBrewSessionInput,
} from './schemas.ts';
import { startBrewSession } from './start.ts';

export const brewSessions = createRoutes('/api/brew-sessions', 'brouwsessies');

const sessieNietGevonden = 'Er bestaat geen brouwsessie met dit id (ze kan uit de historiek gevallen zijn)';

function sessieOfFout(id: number) {
  if (!getBrewSession(id)) throw new HttpFout(404, `brouwsessie ${id} niet gevonden`);
}

brewSessions.route({
  method: 'get',
  path: '/',
  summary: 'De laatste brouwsessies',
  description:
    `De ${BREW_SESSION_HISTORY} recentste brouwsessies over alle recepten heen, recentste eerst, met de receptnaam, ` +
    'het geplande recept, het verslag van de ketel en de opmerkingen.',
  response: RecentBrewSessionList,
  responseDescription: 'De sessies; een lege lijst als er nog niet gebrouwen werd',
  handler: () => getRecentBrewSessions(),
});

brewSessions.route({
  method: 'post',
  path: '/:id/comments',
  summary: 'Opmerking bij een brouwsessie plaatsen',
  description: 'Voegt een opmerking toe aan een sessie in de historiek. Valt de sessie later uit de historiek, dan verdwijnt de opmerking mee.',
  params: BrewSessionIdParams,
  body: CommentInput,
  status: 201,
  response: BrewSessionComment,
  responseDescription: 'De geplaatste opmerking',
  errors: { 404: sessieNietGevonden },
  handler: ({ params, body }) => {
    sessieOfFout(params.id);
    return addComment(params.id, body.text);
  },
});

brewSessions.route({
  method: 'delete',
  path: '/:id/comments/:commentId',
  summary: 'Opmerking bij een brouwsessie verwijderen',
  params: CommentParams,
  status: 204,
  response: BrewSessionComment,
  responseDescription: 'De opmerking is verwijderd',
  errors: { 404: 'De brouwsessie bestaat niet, of de opmerking hoort niet bij deze sessie' },
  handler: ({ params }) => {
    sessieOfFout(params.id);
    const opmerking = getComments(params.id).find((c) => c.id === params.commentId);
    if (!opmerking || !deleteComment(params.id, params.commentId)) {
      throw new HttpFout(404, `opmerking ${params.commentId} hoort niet bij brouwsessie ${params.id}`);
    }
    return opmerking;
  },
});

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
