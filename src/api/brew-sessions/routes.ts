import { createRoutes, HttpFout } from '../openapi/route.ts';

import { getAllBrewSessions, getBrewSessionById } from '../../database/brew-sessions/queries.ts';
import {
  BrewSessionIdParams,
  BrewSessionListResponse,
  BrewSessionDetailResponse,
} from './schemas.ts';

export const brewSessions = createRoutes('/api/brew-sessions', 'brouwsessies');

brewSessions.route({
  method: 'get',
  path: '/',
  summary: 'Alle brouwsessies',
  response: BrewSessionListResponse,
  responseDescription: 'Lijst van alle brouwsessies, nieuwste eerst',
  handler: () => {
    return getAllBrewSessions();
  },
});

brewSessions.route({
  method: 'get',
  path: '/:id',
  summary: 'Eén brouwsessie met geschaald recept en gebeurtenissen',
  params: BrewSessionIdParams,
  response: BrewSessionDetailResponse,
  responseDescription: 'De brouwsessie inclusief geschaald recept en chronologische gebeurtenissen',
  errors: {
    404: 'Er bestaat geen brouwsessie met dit id',
  },
  handler: ({ params }) => {
    const session = getBrewSessionById(params.id);
    if (!session) {
      throw new HttpFout(404, `brouwsessie ${params.id} niet gevonden`);
    }
    return session;
  },
});
