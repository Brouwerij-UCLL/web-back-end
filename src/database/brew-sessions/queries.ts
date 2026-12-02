import { db } from '../db.ts';
import { getRecept } from '../recepten/queries.ts';
import { scaleRecipe } from '../recepten/scale.ts';

export interface BrewSessionRow {
    id: number;
    recipe_id: number | null;
    recipe_name: string;
    target_volume_l: number;
    status: 'aangemaakt' | 'bezig' | 'voltooid' | 'geannuleerd' | 'vergist';
    start_time: string;
    end_time: string | null;
}

interface BrewSessionDetailRow extends BrewSessionRow {
    scale_factor: number;
    notes: string | null;
}

export function getAllBrewSessions(): BrewSessionRow[] {
    return db.prepare(`
        SELECT
            id,
            recipe_id,
            recipe_name,
            target_volume_l,
            status,
            start_time,
            end_time
        FROM brew_sessions
        ORDER BY start_time DESC, id DESC
    `).all() as unknown as BrewSessionRow[];
}

export function getBrewSessionById(id: number) {
    const session = db.prepare(`
        SELECT
            id,
            recipe_id,
            recipe_name,
            target_volume_l,
            scale_factor,
            start_time,
            end_time,
            status,
            notes
        FROM brew_sessions
        WHERE id = ?
    `).get(id) as unknown as BrewSessionDetailRow | undefined;

    if (!session) return null;

    // Geschaald recept berekenen
    let scaled_recipe = null;
    if (session.recipe_id !== null) {
        const baseRecipe = getRecept(session.recipe_id);
        if (baseRecipe) {
            scaled_recipe = scaleRecipe(baseRecipe, session.target_volume_l);
        }
    }

    // Stappen van deze brouwsessie ophalen
    const steps = db.prepare(`
        SELECT
            id,
            step_type,
            step_order,
            name,
            target_temperature_c,
            target_duration_seconds,
            status,
            started_at,
            completed_at
        FROM brew_session_steps
        WHERE brew_session_id = ?
        ORDER BY step_order ASC
    `).all(id) as any[];

    const rawEvents = db.prepare(`
        SELECT
            id,
            event_type,
            message,
            created_at
        FROM brew_session_events
        WHERE brew_session_id = ?
    `).all(id) as any[];

    // Samenvoegen en chronologisch sorteren
    const events = [
        ...steps.map((s) => ({
            timestamp: s.started_at ?? session.start_time,
            type: 'step' as const,
            step_type: s.step_type,
            step_order: s.step_order,
            name: s.name,
            status: s.status,
            target_temperature_c: s.target_temperature_c,
            target_duration_seconds: s.target_duration_seconds,
            started_at: s.started_at,
            completed_at: s.completed_at,
            message: null,
        })),
        ...rawEvents.map((e) => ({
            timestamp: e.created_at,
            type: e.event_type as 'error' | 'online' | 'offline',
            step_type: null,
            step_order: null,
            name: e.event_type,
            status: null,
            target_temperature_c: null,
            target_duration_seconds: null,
            started_at: null,
            completed_at: null,
            message: e.message,
        })),
    ].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    return {
        ...session,
        scaled_recipe,
        events,
    };
}
