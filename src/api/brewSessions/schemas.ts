import { z } from 'zod';
import { config } from '../../config.ts';
import { BREW_SESSION_STATUSES } from '../../database/brewSessions/queries.ts';
import { DeviceParams } from '../devices/schemas.ts';

const maxLiter = config.maxVolumeLiter;

// ----- Invoer -----

export const StartBrewSessionInput = z
  .object({
    recipe_id: z
      .number({ error: 'recipe_id is verplicht en moet een getal zijn' })
      .int()
      .positive()
      .meta({ description: 'Id van het recept (GET /api/recipes)' }),
    volume_l: z
      .number({ error: 'volume is verplicht en moet een getal zijn' })
      .positive('volume moet groter zijn dan 0 liter')
      .max(maxLiter, `volume mag maximaal ${maxLiter} liter zijn`)
      .meta({ description: `Te brouwen volume in liter, groter dan 0 en hoogstens ${maxLiter} (MAX_VOLUME_LITER)` }),
    mac: DeviceParams.shape.mac.meta({
      description: 'MAC-adres van de installatie die het recept krijgt (GET /api/devices), 12 hexadecimale tekens zonder dubbelpunten',
      example: '3c0f02d73ff4',
    }),
  })
  .strict()
  .meta({ example: { recipe_id: 1, volume_l: 25, mac: '3c0f02d73ff4' } });

// ----- Antwoorden -----

const geschaaldReceptVoorbeeld = {
  recipe_id: 1,
  name: 'Citra Breeze IPA',
  beer_style: 'Session IPA',
  base_volume_l: 20,
  volume_l: 25,
  scale_factor: 1.25,
  water: { mash_water_l: 22.5, sparge_water_l: 15 },
  ingredients: [{ ingredient_id: 1, name: 'Pilsner Malt', manufacturer: 'Dingemans', amount_g: 5000 }],
  hops: [{ id: 1, hop_id: 1, name: 'Citra', alpha_acid_percentage: 12, type: 1, origin: 'USA', amount_g: 25, boil_time_min: 60 }],
  extras: [],
  mash_schedule: { steps: [{ step_nr: 1, temperature_c: 65, duration_min: 60 }] },
  boil_time: { temperature: 100, duration: 60 },
  fermentation_schedule: { steps: [{ step_nr: 1, temperature_c: 20, duration_days: 10 }] },
};

export const BrewSession = z
  .object({
    id: z.number().int(),
    recipe_id: z.number().int().nullable().meta({ description: 'null als het recept intussen verwijderd is' }),
    volume_l: z.number().meta({ description: 'Te brouwen volume in liter' }),
    scale_factor: z.number().meta({ description: 'volume_l / base_volume_l van het recept' }),
    status: z.enum(BREW_SESSION_STATUSES),
    started_at: z.string().meta({ description: 'Tijdstip in het formaat "JJJJ-MM-DD uu:mm:ss"' }),
    ended_at: z.string().nullable(),
    recipe_snapshot: z
      .record(z.string(), z.unknown())
      .meta({ description: 'Kopie van het geschaalde recept zoals het naar ketel en kast ging' }),
    mac: z.string().meta({ description: 'De installatie die het recept kreeg; /start gaat naar diezelfde mac' }),
    message_id: z.string().meta({ description: 'message_id van de ack waarmee de installatie het recept bevestigde' }),
  })
  .meta({
    example: {
      id: 1,
      recipe_id: 1,
      volume_l: 25,
      scale_factor: 1.25,
      status: 'gestart',
      started_at: '2026-11-26 10:00:00',
      ended_at: null,
      recipe_snapshot: geschaaldReceptVoorbeeld,
      mac: '3c0f02d73ff4',
      message_id: 'b41d07aa',
    },
  });

// ----- Historiek: GET /api/recipes/{id}/brew-sessions en GET /api/brew-sessions -----

const verslagVoorbeeld = {
  recept: 'Boheems Goud',
  modus: 'automatisch',
  afgebroken: false,
  duur_s: 629,
  pauzes: 2,
  sensorfouten: 0,
  stappen: [
    { stap: 1, plan_temp: 65, plan_min: 60, temp: 64.8, min: 60, duur_s: 3612, sg: 1.052, ph: 5.4 },
    { stap: 2, plan_temp: 78, plan_min: 5, temp: 78, min: 5, duur_s: 305 },
  ],
  spoelen_s: 65,
};

const opmerkingVoorbeeld = { id: 3, session_id: 12, text: 'Iets te bitter, volgende keer minder hop', created_at: '2026-12-01 14:02:11' };

export const BrewSessionComment = z
  .object({
    id: z.number().int(),
    session_id: z.number().int(),
    text: z.string(),
    created_at: z.string().meta({ description: 'Tijdstip in het formaat "JJJJ-MM-DD uu:mm:ss"' }),
  })
  .meta({ example: opmerkingVoorbeeld });

const historiekVoorbeeld = {
  id: 12,
  recipe_id: 8,
  volume_l: 25,
  scale_factor: 1.25,
  status: 'klaar',
  started_at: '2026-12-01 09:00:00',
  ended_at: '2026-12-01 13:10:00',
  recipe_snapshot: { recipe_id: 8, name: 'Boheems Goud', base_volume_l: 20, volume_l: 25, scale_factor: 1.25 },
  report: verslagVoorbeeld,
  mac: '3c0f02d73ff4',
  paused: false,
  comments: [opmerkingVoorbeeld],
};

const historiekVelden = {
  id: z.number().int(),
  recipe_id: z.number().int().nullable(),
  volume_l: z.number().nullable().meta({ description: 'Gebrouwen volume in liter; null als de sessie niet via de API gestart werd' }),
  scale_factor: z.number().nullable().meta({ description: 'volume_l / base_volume_l; null als het volume onbekend is' }),
  status: z.enum(BREW_SESSION_STATUSES),
  started_at: z.string().meta({ description: 'Tijdstip in het formaat "JJJJ-MM-DD uu:mm:ss"' }),
  ended_at: z.string().nullable(),
  recipe_snapshot: z
    .record(z.string(), z.unknown())
    .meta({ description: 'Het recept zoals het gepland was: geschaald bij een gestarte sessie, anders het recept op het moment van het verslag' }),
  report: z
    .record(z.string(), z.unknown())
    .nullable()
    .meta({ description: 'Het verslag van de ketel (brouwer/<mac>/brouw/verslag): wat er effectief gebeurde; null zolang er geen is' }),
  mac: z.string().nullable().meta({ description: 'De installatie van de sessie; null als die onbekend is' }),
  paused: z.boolean().meta({ description: 'true als de installatie gepauzeerd is (de status blijft dan bezig)' }),
};

// Een sessie zoals ze in de database staat, zonder opmerkingen; GET /api/brew-sessions bouwt hierop verder.
export const BrewSessionBase = z.object(historiekVelden);

const opmerkingenVeld = {
  comments: z.array(BrewSessionComment).meta({ description: 'Opmerkingen bij de sessie, oudste eerst' }),
};

export const RecipeBrewSession = BrewSessionBase.extend(opmerkingenVeld).meta({ example: historiekVoorbeeld });

export const RecipeBrewSessionList = z.array(RecipeBrewSession).meta({
  description: 'Hoogstens de 5 recentste sessies van het recept, recentste eerst',
  example: [historiekVoorbeeld],
});

export const RecentBrewSession = z
  .object({
    ...historiekVelden,
    ...opmerkingenVeld,
    recipe_name: z
      .string()
      .nullable()
      .meta({ description: 'Naam van het recept; uit de bewaarde kopie als het recept verwijderd of onbekend is' }),
  })
  .meta({ example: { ...historiekVoorbeeld, recipe_name: 'Boheems Goud' } });

export const RecentBrewSessionList = z.array(RecentBrewSession).meta({
  description: 'Hoogstens de 5 recentste sessies over alle recepten heen, recentste eerst',
  example: [{ ...historiekVoorbeeld, recipe_name: 'Boheems Goud' }],
});

// ----- Sessies opvragen: GET /api/brew-sessions en GET /api/brew-sessions/{id} -----

export const BrewSessionQuery = z
  .object({
    status: z
      .enum(BREW_SESSION_STATUSES, { error: `status moet een van ${BREW_SESSION_STATUSES.join(', ')} zijn` })
      .optional()
      .meta({ description: 'Alleen sessies met deze status' }),
    mac: DeviceParams.shape.mac.optional().meta({ description: 'Alleen sessies van deze installatie (12 hexadecimale tekens)' }),
  })
  .meta({ example: { status: 'bezig', mac: '3c0f02d73ff4' } });

const sessieVoorbeeld = {
  id: 1,
  recipe_id: 1,
  volume_l: 25,
  scale_factor: 1.25,
  status: 'bezig',
  paused: false,
  started_at: '2026-12-01 09:00:00',
  ended_at: null,
  recipe_snapshot: geschaaldReceptVoorbeeld,
  report: null,
  mac: '3c0f02d73ff4',
  last_message: { nr: '1234', naam: 'volgende_stap', stap: 2, since: '2026-12-01 09:41:12', at: '2026-12-01 09:41:12' },
  live_status: { fase: 'maischen', stap: 2, doel: 63, rest: 754, pauze: false, at: '2026-12-01 09:43:57' },
};

export const BrewMessage = z
  .looseObject({
    nr: z.string().meta({ description: 'Nummer van de melding, zoals de ketel het stuurt (alleen om dubbele te herkennen)' }),
    naam: z.string().meta({ description: 'Soort melding, bv. volgende_stap, hop_alarm, pauze, stop' }),
    since: z.string().meta({ description: 'Wanneer deze melding binnenkwam ("JJJJ-MM-DD uu:mm:ss", UTC)' }),
    at: z.string().meta({ description: 'Wanneer ze het laatst binnenkwam ("JJJJ-MM-DD uu:mm:ss", UTC)' }),
  })
  .meta({
    description:
      'Laatste melding van de ketel (brouwer/<mac>/brouw/melding), met de extra velden van de ketel ' +
      '(bv. stap, hop, extra, sg, ph, fase, reden)',
  });

export const BrewStatus = z
  .looseObject({
    fase: z.string().meta({ description: 'geen, maischen, spoelen of koken' }),
    stap: z.number().nullable().optional().meta({ description: 'Huidige maischstap' }),
    doel: z.number().nullable().optional().meta({ description: 'Doeltemperatuur in °C' }),
    rest: z.number().nullable().optional().meta({ description: 'Resterende seconden van de stap of van het koken' }),
    pauze: z.boolean().optional(),
    at: z.string().meta({ description: 'Wanneer deze toestand binnenkwam ("JJJJ-MM-DD uu:mm:ss", UTC)' }),
  })
  .meta({ description: 'Laatste toestand van de ketel (brouwer/<mac>/brouw/status, ongeveer elke seconde)' });

export const BrewSessionDetail = BrewSessionBase.extend({
  last_message: BrewMessage.nullable().meta({
    description:
      'Laatste melding van de ketel (brouwer/<mac>/brouw/melding); alleen bij een sessie die gestart of bezig is, ' +
      'anders null. Live volgen via /api/events (brouw.melding).',
  }),
  live_status: BrewStatus.nullable().meta({
    description:
      'Laatste toestand van de ketel (brouwer/<mac>/brouw/status); alleen bij een sessie die gestart of bezig is, ' +
      'anders null. Live volgen via /api/events (brouw.status).',
  }),
}).meta({ example: sessieVoorbeeld });

export const BrewSessionList = z.array(BrewSessionDetail).meta({
  description: 'De bewaarde sessies, recentste eerst',
  example: [sessieVoorbeeld],
});

// ----- Brouwsessie laten beginnen: POST /api/brew-sessions/{id}/start -----

export const BrewSessionParams = z
  .object({ id: z.coerce.number().int().positive().meta({ description: 'Id van de brouwsessie', example: 1 }) })
  .meta({ example: { id: 1 } });

// ----- Metingen van een sessie: GET /api/brew-sessions/{id}/measurements -----

export const MeasurementQuery = z
  .object({
    sensor: z
      .string()
      .trim()
      .min(1, 'sensor mag niet leeg zijn')
      .optional()
      .meta({ description: 'Alleen de metingen van deze sensor, bv. temperatuur; zonder: alle sensoren', example: 'temperatuur' }),
  })
  .meta({ example: { sensor: 'temperatuur' } });

const metingVoorbeeld = [
  { device_mac: '3c0f02d73ff4', sensor: 'temperatuur', value: 64.9, unit: '°C', timestamp: '2026-12-08 09:41:00' },
  { device_mac: '3c0f02d73ff4', sensor: 'temperatuur', value: 65.3, unit: '°C', timestamp: '2026-12-08 09:41:05' },
  { device_mac: '3c0f02d73ff4', sensor: 'temperatuur', value: 65.8, unit: '°C', timestamp: '2026-12-08 09:41:10' },
];

export const Measurement = z.object({
  device_mac: z.string().meta({ description: 'Het toestel dat de meting stuurde' }),
  sensor: z.string(),
  value: z.number(),
  unit: z.string().nullable().meta({ description: 'Eenheid uit het info-bericht van het toestel, bv. °C; null als onbekend' }),
  timestamp: z.string().meta({ description: 'Wanneer de back-end de meting ontving ("JJJJ-MM-DD uu:mm:ss", UTC)' }),
});

export const MeasurementList = z.array(Measurement).meta({
  description: 'De metingen in volgorde van tijd, oudste eerst',
  example: metingVoorbeeld,
});

export const RunBrewSessionResult = z
  .object({
    id: z.number().int(),
    status: z.literal('bezig'),
    mac: z.string().meta({ description: 'De installatie die cmd/start bevestigde' }),
    message_id: z.string().meta({ description: 'message_id van haar ack' }),
  })
  .meta({ example: { id: 1, status: 'bezig', mac: '3c0f02d73ff4', message_id: '7f3a9c2e' } });

// ----- Besturen tijdens het brouwen: POST /api/brew-sessions/{id}/next, /pause, /resume, /stop -----

export const BrewSessionCommandResult = z
  .object({
    id: z.number().int(),
    command: z.enum(['next', 'pause', 'resume', 'stop']).meta({ description: 'De opdracht die de installatie bevestigde' }),
    status: z.enum(BREW_SESSION_STATUSES),
    paused: z.boolean().meta({ description: 'Of de installatie nu gepauzeerd is' }),
    mac: z.string().meta({ description: 'De installatie die de opdracht bevestigde' }),
    message_id: z.string().meta({ description: 'message_id van haar ack' }),
  })
  .meta({ example: { id: 1, command: 'pause', status: 'bezig', paused: true, mac: '3c0f02d73ff4', message_id: '9a1c44d0' } });

// ----- Opmerkingen: POST en DELETE /api/history/{id}/comments -----

export const CommentParams = z
  .object({
    id: z.coerce.number().int().positive().meta({ description: 'Id van de brouwsessie', example: 12 }),
    commentId: z.coerce.number().int().positive().meta({ description: 'Id van de opmerking', example: 3 }),
  })
  .meta({ example: { id: 12, commentId: 3 } });

export const CommentInput = z
  .object({
    text: z
      .string({ error: 'tekst is verplicht' })
      .trim()
      .min(1, 'tekst is verplicht')
      .max(1000, 'tekst mag maximaal 1000 tekens lang zijn')
      .meta({ description: 'De opmerking, 1 tot 1000 tekens' }),
  })
  .strict()
  .meta({ example: { text: 'Iets te bitter, volgende keer minder hop' } });
