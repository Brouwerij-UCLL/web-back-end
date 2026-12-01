import type { Recipe } from '../recepten/queries.ts';

// Schaalt een recept naar het gevraagde volume: elke hoeveelheid (mout, hop, extra's, water) maal
// volume_l / base_volume_l. Temperaturen, tijden en stappen (ook de kookstap) blijven gelijk.

export type ScaledRecipe = Omit<Recipe, 'id' | 'description' | 'created_at' | 'updated_at'> & {
  recipe_id: number;
  volume_l: number;
  scale_factor: number;
};

// Afronden zonder rekenruis (bv. 2875.0000000000005 wordt 2875).
const afronden = (waarde: number, decimalen: number) => Math.round(waarde * 10 ** decimalen) / 10 ** decimalen;

// Gram, milliliter en liter op 0,1 nauwkeurig; stuks als heel aantal, minstens 1.
function schaalExtra(hoeveelheid: number, eenheid: string, factor: number): number {
  const geschaald = hoeveelheid * factor;
  return eenheid.trim().toLowerCase() === 'stuks' ? Math.max(1, Math.round(geschaald)) : afronden(geschaald, 1);
}

export function scaleRecipe(recept: Recipe, volume_l: number): ScaledRecipe {
  const factor = volume_l / recept.base_volume_l;
  return {
    recipe_id: recept.id,
    name: recept.name,
    beer_style: recept.beer_style,
    base_volume_l: recept.base_volume_l,
    volume_l,
    scale_factor: afronden(factor, 4),
    water: recept.water && {
      mash_water_l: afronden(recept.water.mash_water_l * factor, 2),
      sparge_water_l: afronden(recept.water.sparge_water_l * factor, 2),
    },
    ingredients: recept.ingredients.map((ingredient) => ({ ...ingredient, amount_g: afronden(ingredient.amount_g * factor, 1) })),
    hops: recept.hops.map((hop) => ({ ...hop, amount_g: afronden(hop.amount_g * factor, 1) })),
    extras: recept.extras.map((extra) => ({ ...extra, amount: schaalExtra(extra.amount, extra.unit, factor) })),
    mash_schedule: recept.mash_schedule,
    boil_time: recept.boil_time,
    fermentation_schedule: recept.fermentation_schedule,
  };
}
