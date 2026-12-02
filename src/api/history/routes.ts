import { addComment, deleteComment, getComments } from '../../database/brewSessions/comments.ts';
import { BREW_SESSION_HISTORY, getBrewSession, getRecentBrewSessions } from '../../database/brewSessions/queries.ts';
import { BrewSessionComment, BrewSessionParams, CommentInput, CommentParams, RecentBrewSessionList } from '../brewSessions/schemas.ts';
import { createRoutes, HttpFout } from '../openapi/route.ts';

// De historiek: de laatste opgeslagen brouwsessies en opmerkingen erbij.
// De historiek van één recept staat bij de recepten (GET /api/recipes/{id}/brew-sessions), ook in deze groep.
export const history = createRoutes('/api/history', 'historiek');

function sessieOfFout(id: number) {
  if (!getBrewSession(id)) throw new HttpFout(404, `brouwsessie ${id} niet gevonden`);
}

history.route({
  method: 'get',
  path: '/',
  summary: 'De laatste opgeslagen brouwsessies',
  description:
    `De ${BREW_SESSION_HISTORY} recentste brouwsessies over alle recepten heen, recentste eerst, met de receptnaam, ` +
    'het geplande recept, het verslag van de ketel en de opmerkingen.',
  response: RecentBrewSessionList,
  responseDescription: 'De sessies; een lege lijst als er nog niet gebrouwen werd',
  handler: () => getRecentBrewSessions(),
});

history.route({
  method: 'post',
  path: '/:id/comments',
  summary: 'Opmerking bij een brouwsessie plaatsen',
  description: 'Voegt een opmerking toe aan een sessie in de historiek. Valt de sessie later uit de historiek, dan verdwijnt de opmerking mee.',
  params: BrewSessionParams,
  body: CommentInput,
  status: 201,
  response: BrewSessionComment,
  responseDescription: 'De geplaatste opmerking',
  errors: { 404: 'Er bestaat geen brouwsessie met dit id (ze kan uit de historiek gevallen zijn)' },
  handler: ({ params, body }) => {
    sessieOfFout(params.id);
    return addComment(params.id, body.text);
  },
});

history.route({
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
