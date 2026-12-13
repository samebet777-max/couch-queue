// Decides which alerts a household should get, from its saved list and fresh TMDB details.
// No imports, so it runs the same in the Supabase function and in tests.

export type Saved = {
  id: number;
  kind?: 'movie';
  name: string;
  list: 'watching' | 'waiting' | 'want' | 'done';
  addedAt: number;
  updatedAt: number;
  removed?: boolean;
  watchers?: string[];
  waitingSince?: string;
  newEpisodes?: boolean;
  seenSeason?: number;
  addedBy?: string;
  watchStyle?: 'binge' | 'weekly';
};

export type Household = {
  code: string;
  members: Record<string, { id: string; removed?: boolean }>;
  shows: Record<string, Saved>;
};

type Episode = { air_date: string | null; episode_number: number; season_number: number; episode_type?: string };
export type TvDetails = {
  last_episode_to_air: Episode | null;
  next_episode_to_air: Episode | null;
  seasons?: { season_number: number; air_date: string | null; episode_count?: number }[];
  genres?: { id: number }[];
};
export type MovieDetails = { release_date: string | null };

export type Alert = {
  showKey: string;
  /** Unique per household and show, so each alert goes out once. */
  event: string;
  members: string[];
  title: string;
  body: string;
  url: string;
};

/** Only recent news counts, so turning alerts on doesn't bring up things from long ago. */
const RECENT_DAYS = 3;

export function dateIn(timeZone: string, d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

const pretty = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

/**
 * The newest episode out by today. TMDB can take most of a day to move an episode from
 * "next" to "last", so a next episode dated today or earlier counts as out.
 */
export function newestAired(d: TvDetails, today: string) {
  const next = d.next_episode_to_air;
  if (next?.air_date && next.air_date <= today) return next;
  const last = d.last_episode_to_air;
  return last?.air_date && last.air_date <= today ? last : null;
}

// Binge mode, the same as src/lib/binge.ts in the app: a new season moves the show into
// Watching as usual, but its tag and alert wait until the whole season is out. Keep the two in step.

/** Soaps, talk shows and news air most days, so nobody waits for the end of their season. */
const DAILY_GENRES = new Set([10763, 10766, 10767]);
const DAILY_SEASON_LENGTH = 40;

export function watchStyle(saved: Saved, d: TvDetails): 'binge' | 'weekly' {
  if (saved.watchStyle) return saved.watchStyle;
  if (d.genres?.some((g) => DAILY_GENRES.has(g.id))) return 'weekly';
  const longest = Math.max(0, ...(d.seasons ?? []).filter((s) => s.season_number > 0).map((s) => s.episode_count ?? 0));
  return longest > DAILY_SEASON_LENGTH ? 'weekly' : 'binge';
}

/** Whether the season of the newest aired episode is all out: its finale aired, or its last listed episode did with nothing more scheduled. */
export function seasonComplete(d: TvDetails, today: string) {
  const aired = newestAired(d, today);
  if (!aired?.air_date) return false;
  const total = d.seasons?.find((s) => s.season_number === aired.season_number)?.episode_count ?? 0;
  const next = d.next_episode_to_air;
  const moreScheduled =
    !!next && next !== aired && next.season_number === aired.season_number && next.episode_number > aired.episode_number;
  return !moreScheduled && (aired.episode_type === 'finale' || (total > 0 && aired.episode_number >= total));
}

/**
 * The newest season that counts as out for the "New episodes!" tag (as taggedSeason in the
 * app). In binge mode a season still airing leaves the one before it as the newest.
 */
export function taggedSeason(saved: Saved, d: TvDetails, today: string) {
  const aired = newestAired(d, today);
  if (!aired) return 0;
  if (watchStyle(saved, d) === 'weekly' || seasonComplete(d, today)) return aired.season_number;
  return aired.season_number - 1;
}

/** When a show went into Waiting or Want to see; older records fall back to the day it was added. */
const listedSince = (saved: Saved) => saved.waitingSince ?? new Date(saved.addedAt).toISOString().slice(0, 10);

/**
 * The moves into Watching that the app makes when it opens (src/lib/smart-lists.ts,
 * automaticChanges), done here too so a show moves on the next check even if nobody opens
 * the app. Only ever moves INTO Watching. Returns null when nothing should change.
 */
export function moveFor(saved: Saved, d: TvDetails | MovieDetails, today: string): Partial<Saved> | null {
  if (saved.removed || saved.list === 'done' || saved.list === 'watching') return null;
  if (saved.kind === 'movie') {
    const out = (d as MovieDetails).release_date;
    return saved.list === 'waiting' && out && out <= today && out > listedSince(saved)
      ? { list: 'watching', newEpisodes: true, waitingSince: undefined }
      : null;
  }
  const aired = newestAired(d as TvDetails, today);
  if (!aired?.air_date) return null;
  const season = taggedSeason(saved, d as TvDetails, today);
  const back = aired.air_date > listedSince(saved);
  const newSeason = saved.seenSeason !== undefined && season > saved.seenSeason;
  if (!back && !newSeason) return null;
  // Binge mode, season still airing: into Watching without the tag, which comes with the finale.
  return season < aired.season_number
    ? { list: 'watching', waitingSince: undefined, seenSeason: Math.min(saved.seenSeason ?? season, season) }
    : { list: 'watching', newEpisodes: true, waitingSince: undefined, seenSeason: season };
}

export function alertsFor(
  household: Household,
  details: (key: string, saved: Saved) => TvDetails | MovieDetails | undefined,
  today: string,
): Alert[] {
  const everyone = Object.values(household.members)
    .filter((m) => !m.removed)
    .map((m) => m.id);
  const alerts: Alert[] = [];

  for (const [key, saved] of Object.entries(household.shows)) {
    if (saved.removed || saved.list === 'done') continue;
    const d = details(key, saved);
    if (!d) continue;
    const members = saved.watchers?.length ? saved.watchers.filter((w) => everyone.includes(w)) : everyone;
    if (members.length === 0) continue;
    const since = listedSince(saved);
    const url = saved.kind === 'movie' ? `/movie/${saved.id}` : `/show/${saved.id}`;
    const add = (event: string, title: string, body: string) =>
      alerts.push({ showKey: key, event, members, title, body, url });

    if (saved.kind === 'movie') {
      const out = (d as MovieDetails).release_date;
      if (saved.list === 'waiting' && out && out <= today && out > since && daysBetween(out, today) <= RECENT_DAYS) {
        add('released', `${saved.name} is out now!`, 'It’s on your Watching list.');
      }
      continue;
    }

    const { next_episode_to_air: next, seasons } = d as TvDetails;
    const last = newestAired(d as TvDetails, today);
    const aired = last?.air_date;
    const recent = (date: string | null | undefined): date is string =>
      !!date && date <= today && daysBetween(date, today) <= RECENT_DAYS;
    const parked = saved.list === 'waiting' || saved.list === 'want';
    const binge = watchStyle(saved, d as TvDetails) === 'binge';
    if (binge) {
      // Binge mode: one alert when the season's last episode is out, not when it starts.
      const cameBack =
        last &&
        recent(aired) &&
        seasonComplete(d as TvDetails, today) &&
        (saved.newEpisodes ||
          (parked && aired > since) ||
          (saved.seenSeason !== undefined && last.season_number > saved.seenSeason));
      if (cameBack && last) {
        add(
          `complete:S${last.season_number}`,
          `${saved.name}: the whole season is out!`,
          `All of season ${last.season_number} is out, ready to binge. It’s on your Watching list.`,
        );
      }
    } else {
      // A season whose first episode aired in the last few days, even if the app hasn't been opened.
      const premiere = seasons?.find((x) => x.season_number === last?.season_number)?.air_date;
      const cameBack =
        last &&
        recent(aired) &&
        (saved.newEpisodes ||
          (parked && aired > since) ||
          (saved.seenSeason !== undefined && last.season_number > saved.seenSeason) ||
          recent(premiere));
      if (cameBack && last) {
        const first = last.season_number <= 1;
        add(
          `back:S${last.season_number}`,
          first ? `${saved.name} has premiered!` : `${saved.name} is back!`,
          `${first ? 'The first episodes are' : `New episodes of season ${last.season_number} are`} out. It’s on your Watching list.`,
        );
      }
    }

    if (saved.list === 'want') continue;
    if (next?.air_date && next.episode_number === 1 && next.air_date > today) {
      const season = next.season_number;
      if (daysBetween(today, next.air_date) === 1) {
        add(
          `tomorrow:S${season}`,
          `${saved.name} returns tomorrow`,
          binge
            ? `Season ${season} starts ${pretty(next.air_date)}. We’ll hold it for binging and tell you when the whole season is out.`
            : `Season ${season} starts ${pretty(next.air_date)}.`,
        );
      } else {
        add(
          `date:S${season}:${next.air_date}`,
          `${saved.name}: season ${season} has a date`,
          `Season ${season} premieres ${pretty(next.air_date)}.`,
        );
      }
    }
  }
  return alerts;
}
