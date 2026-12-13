// Binge mode: when a new season starts the show moves to Watching marked "Holding to binge",
// and gets its "New episodes!" tag and alert only once the whole season is out. Mirrored in supabase/functions/check-shows/alerts.ts, so the app and
// the 3-hourly check agree; keep the two in step.
import { localDate } from './dates';
import { newestAired } from './episodes';
import type { SavedShow, WatchStyle } from './household';
import type { TmdbShow } from './tmdb';

/** Soaps, talk shows and news air most days, so nobody waits for the end of their season. */
const DAILY_GENRES = new Set([10763, 10766, 10767]);
/** A season this long is a daily show, whatever its genre. */
const DAILY_SEASON_LENGTH = 40;

/** What a show does by default: daily shows go week by week, everything else waits for the whole season. */
export function usualWatchStyle(show: TmdbShow): WatchStyle {
  if (show.genres?.some((g) => DAILY_GENRES.has(g.id))) return 'weekly';
  const longest = Math.max(0, ...(show.seasons ?? []).filter((s) => s.season_number > 0).map((s) => s.episode_count ?? 0));
  return longest > DAILY_SEASON_LENGTH ? 'weekly' : 'binge';
}

export function watchStyle(saved: Pick<SavedShow, 'watchStyle'>, show: TmdbShow): WatchStyle {
  return saved.watchStyle ?? usualWatchStyle(show);
}

export type SeasonSoFar = {
  season: number;
  /** Newest aired episode number in that season. */
  aired: number;
  /** Episodes in the season, when TMDB knows (0 when it doesn't). */
  total: number;
  /** The season's last episode is out. */
  complete: boolean;
  /** Air date of the newest aired episode. */
  airedOn: string;
};

/**
 * Where the newest season with an aired episode stands. It's complete when its finale has
 * aired, or when the last listed episode is out and nothing later in that season is scheduled.
 */
export function seasonSoFar(show: TmdbShow, today = localDate()): SeasonSoFar | null {
  const aired = newestAired(show, today);
  if (!aired?.air_date) return null;
  const season = aired.season_number;
  const total = show.seasons?.find((s) => s.season_number === season)?.episode_count ?? 0;
  const next = show.next_episode_to_air;
  const moreScheduled = !!next && next !== aired && next.season_number === season && next.episode_number > aired.episode_number;
  const complete =
    !moreScheduled && (aired.episode_type === 'finale' || (total > 0 && aired.episode_number >= total));
  return { season, aired: aired.episode_number, total: Math.max(total, aired.episode_number), complete, airedOn: aired.air_date };
}

/**
 * How far a season still airing has got: "Holding to binge: 3 of 10 out" in binge mode,
 * "Airing now: 3 of 10 out" week by week. Null once the season is complete.
 */
export function airingNote(s: SeasonSoFar, binge: boolean) {
  if (s.complete) return null;
  const lead = binge ? 'Holding to binge' : 'Airing now';
  return s.total > s.aired ? `${lead}: ${s.aired} of ${s.total} out` : `${lead}: ${s.aired} out`;
}
