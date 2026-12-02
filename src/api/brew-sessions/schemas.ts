import { z } from 'zod';
import { Recipe, RecipeIngredient, RecipeExtra } from '../recepten/schemas.ts';

export const BrewSessionIdParams = z.object({
  id: z.coerce.number().int().positive().meta({ example: 1 }),
});

const brewSessionExample = {
  id: 1,
  recipe_id: 2,
  recipe_name: 'Gouden Tripel',
  target_volume_l: 20,
  status: 'voltooid',
  start_time: '2026-11-26 10:00:00',
  end_time: '2026-11-26 14:30:00',
};

export const BrewSessionSummary = z.object({
  id: z.number().int().meta({ example: 1 }),
  recipe_id: z.number().int().nullable().meta({ example: 1 }),
  recipe_name: z.string().meta({ example: 'Gouden Tripel' }),
  target_volume_l: z.number().meta({ example: 20 }),
  status: z.enum(['aangemaakt', 'bezig', 'voltooid', 'geannuleerd', 'vergist']).meta({ example: 'voltooid' }),
  start_time: z.string().meta({ example: '2026-11-26 10:00:00' }),
  end_time: z.string().nullable().meta({ example: '2026-11-26 14:30:00' }),
}).meta({ example: brewSessionExample });

export const BrewSessionListResponse = z.array(BrewSessionSummary).meta({ example: [brewSessionExample] });

export const ScaledRecipe = z.object({
  recipe: z.object({
    id: z.number().int().meta({ example: 2 }),
    name: z.string().meta({ example: 'Gouden Tripel' }),
    beer_style: z.string().nullable().meta({ example: 'Belgische Tripel' }),
    description: z.string().nullable().meta({ example: null }),
    base_volume_l: z.number().meta({ example: 20 }),
    created_at: z.string().meta({ example: '2026-10-14 12:38:49' }),
    updated_at: z.string().meta({ example: '2026-10-14 12:38:49' }),
  }),
  target_volume_l: z.number().meta({ example: 20 }),
  scale_factor: z.number().meta({ example: 1 }),
  water: Recipe.shape.water,
  ingredients: z.array(RecipeIngredient),
  hops: Recipe.shape.hops,
  extras: z.array(RecipeExtra),
  mash_schedule: Recipe.shape.mash_schedule,
  fermentation_schedule: Recipe.shape.fermentation_schedule,
});

export const BrewSessionTimelineEvent = z.object({
  timestamp: z.string().meta({ example: '2026-11-26 10:05:00' }),
  type: z.enum(['step', 'error', 'online', 'offline']).meta({ example: 'step' }),
  step_type: z
    .enum(['schrooten', 'vullen', 'opwarmen', 'maischen', 'spoelen', 'koken', 'overbrengen', 'vergisten'])
    .nullable()
    .meta({ example: 'maischen' }),
  step_order: z.number().int().nullable().meta({ example: 1 }),
  name: z.string().nullable().meta({ example: 'Maischen 62°C' }),
  status: z.enum(['wachtend', 'actief', 'voltooid', 'overgeslagen']).nullable().meta({ example: 'voltooid' }),
  target_temperature_c: z.number().nullable().meta({ example: 62 }),
  target_duration_seconds: z.number().int().nullable().meta({ example: 2400 }),
  started_at: z.string().nullable().meta({ example: '2026-11-26 10:05:00' }),
  completed_at: z.string().nullable().meta({ example: '2026-11-26 10:45:00' }),
  message: z.string().nullable().meta({ example: null }),
});

export const BrewSessionDetailResponse = BrewSessionSummary.extend({
  scale_factor: z.number().meta({ example: 1 }),
  notes: z.string().nullable().meta({ example: null }),
  scaled_recipe: ScaledRecipe.nullable(),
  events: z.array(BrewSessionTimelineEvent),
}).meta({
  example: {
    ...brewSessionExample,
    scale_factor: 1,
    notes: null,
    scaled_recipe: null,
    events: [],
  },
});
