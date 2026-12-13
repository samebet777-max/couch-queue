import { View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { airingNote, seasonSoFar, usualWatchStyle, watchStyle } from '@/lib/binge';
import { showKey, type SavedShow, type WatchStyle } from '@/lib/household';
import { useStore } from '@/lib/store';
import type { TmdbShow } from '@/lib/tmdb';

import { Body, Chips, Label } from './ui';

const OPTIONS: { key: WatchStyle; label: string }[] = [
  { key: 'binge', label: 'Binge the whole season' },
  { key: 'weekly', label: 'Week by week' },
];

/** Binge mode for one show: tag and alert when the whole season is out, or when it starts. */
export function BingeControl({ show, saved }: { show: TmdbShow; saved: SavedShow }) {
  const { patchShows } = useStore();
  const style = watchStyle(saved, show);
  const now = seasonSoFar(show);
  const note = now ? airingNote(now, style === 'binge') : null;
  const choose = (next: WatchStyle) => {
    if (next === style) return;
    // Picking the usual choice again clears it, so the show follows the default.
    patchShows({ [showKey(saved)]: { watchStyle: next === usualWatchStyle(show) ? undefined : next } });
  };
  return (
    <View style={{ gap: Spacing.two }}>
      <Label>How we watch new seasons</Label>
      <Chips options={OPTIONS} value={style} onChange={choose} />
      <Body muted style={{ fontSize: 13 }}>
        {note && style === 'binge'
          ? `${note}. We’ll tell you when the last episode is out.`
          : note
            ? `${note}. We tell you as soon as each new season starts.`
            : style === 'binge'
            ? 'When a new season starts, it goes in Watching marked “Holding to binge”. We’ll tell you when the whole season is out.'
            : 'We’ll tell you as soon as a new season starts.'}
      </Body>
    </View>
  );
}
