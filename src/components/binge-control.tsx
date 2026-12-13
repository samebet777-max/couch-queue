import { View } from 'react-native';

import { Spacing } from '@/constants/theme';
import { airingNote, seasonSoFar, usualWatchStyle, watchStyle } from '@/lib/binge';
import { showKey, type SavedShow, type WatchStyle } from '@/lib/household';
import { useStore } from '@/lib/store';
import type { TmdbShow } from '@/lib/tmdb';

import { Body, Chips, Label } from './ui';

const OPTIONS: { key: WatchStyle; label: string }[] = [
  { key: 'binge', label: 'Wait for the whole season' },
  { key: 'weekly', label: 'Week by week' },
];

/** Binge mode for one show: wait for the whole season, or move on the first new episode. */
export function BingeControl({ show, saved }: { show: TmdbShow; saved: SavedShow }) {
  const { patchShows } = useStore();
  const style = watchStyle(saved, show);
  const now = seasonSoFar(show);
  const note = style === 'binge' && now ? airingNote(now) : null;
  const choose = (next: WatchStyle) => {
    if (next === style) return;
    // Picking the usual choice again clears it, so the show follows the default.
    patchShows({ [showKey(saved)]: { watchStyle: next === usualWatchStyle(show) ? undefined : next } });
  };
  return (
    <View style={{ gap: Spacing.two }}>
      <Label>When a new season starts</Label>
      <Chips options={OPTIONS} value={style} onChange={choose} />
      <Body muted style={{ fontSize: 13 }}>
        {style === 'binge'
          ? `It stays put until the last episode is out, then moves to Watching with a New episodes tag.${note ? ` ${note}.` : ''}`
          : 'It moves to Watching as soon as the first new episode is out.'}
      </Body>
    </View>
  );
}
