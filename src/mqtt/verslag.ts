import { z } from 'zod';
import { saveBrewReport, type BrewReportResult } from '../database/brewSessions/queries.ts';
import { getRecept, getRecepten } from '../database/recepten/queries.ts';

// brouwer/<mac>/brouw/verslag: het verslag van de ketel na een brouwbeurt. Het komt bij de lopende sessie van
// dat recept (die daarmee klaar of mislukt is), of wordt een nieuwe sessie in de historiek van het recept.

const VerslagStap = z.looseObject({
  stap: z.number().int().positive(),
  plan_temp: z.number(),
  plan_min: z.number().nonnegative(),
  temp: z.number(),
  min: z.number().nonnegative(),
  duur_s: z.number().nonnegative(),
  sg: z.number().optional(),
  ph: z.number().optional(),
});

// Extra velden die de ketel later meestuurt, blijven bewaard (looseObject).
export const BrouwVerslag = z.looseObject({
  recept: z.string().trim().min(1),
  modus: z.string(),
  afgebroken: z.boolean(),
  duur_s: z.number().nonnegative(),
  pauzes: z.number().int().nonnegative(),
  sensorfouten: z.number().int().nonnegative(),
  stappen: z.array(VerslagStap),
  spoelen_s: z.number().nonnegative().optional(),
});

export type BrouwVerslag = z.infer<typeof BrouwVerslag>;

// Het recept met deze naam (hoofdletters en spaties rond de naam niet meegerekend).
function zoekRecept(naam: string) {
  const gezocht = naam.trim().toLowerCase();
  const overzicht = getRecepten().find((recept) => recept.name.trim().toLowerCase() === gezocht);
  return overzicht ? getRecept(overzicht.id) : undefined;
}

// Verwerkt één verslag. Geeft het resultaat terug, of undefined als het verslag onleesbaar is.
export function verwerkVerslag(mac: string, payload: string): BrewReportResult | undefined {
  let verslag: BrouwVerslag;
  try {
    verslag = BrouwVerslag.parse(JSON.parse(payload));
  } catch (fout) {
    const reden = fout instanceof z.ZodError ? fout.issues.map((i) => `${i.path.join('.') || 'verslag'}: ${i.message}`).join('; ') : 'geen geldige JSON';
    console.warn(`[VERSLAG] ${mac}: onleesbaar verslag, genegeerd (${reden})`);
    return undefined;
  }

  const recept = zoekRecept(verslag.recept);
  if (!recept) console.warn(`[VERSLAG] ${mac}: recept "${verslag.recept}" bestaat niet; verslag bewaard zonder recept`);

  const resultaat = saveBrewReport(recept?.id ?? null, recept ?? { name: verslag.recept }, verslag, verslag.afgebroken, mac);
  const { session, nieuw } = resultaat;
  console.log(
    `[VERSLAG] ${mac}: "${verslag.recept}" ${verslag.afgebroken ? 'afgebroken' : 'klaar'} → ` +
      `${nieuw ? 'nieuwe' : 'lopende'} brouwsessie ${session.id} (${session.status})`,
  );
  return resultaat;
}
