import type { ReactNode } from 'react';

/**
 * A small neutral pill: a filter in a profile's summary, a skill on a match. One style for both
 * (the skill pills used to be slightly tighter and lighter; they now match the filter chips).
 */
export default function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-700 dark:bg-gray-700 dark:text-gray-200">
      {children}
    </span>
  );
}
