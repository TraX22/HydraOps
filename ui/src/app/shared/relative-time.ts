/**
 * How long ago `ms` was, short and in the language of the interface: "5 min. ago", "hace 3 h".
 * "—" for a time that never was (0).
 */
export function relativeTime(ms: number, lang: string, now = Date.now()): string {
  if (!ms) return '—';
  const minutes = Math.floor((now - ms) / 60000);
  let rtf: Intl.RelativeTimeFormat, nowWord: Intl.RelativeTimeFormat;
  try {
    rtf = new Intl.RelativeTimeFormat(lang || 'en', { style: 'short', numeric: 'always' });
    nowWord = new Intl.RelativeTimeFormat(lang || 'en', { numeric: 'auto' });
  } catch {
    rtf = new Intl.RelativeTimeFormat('en', { style: 'short', numeric: 'always' });
    nowWord = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  }
  if (minutes < 1) return nowWord.format(0, 'second');
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  return rtf.format(-Math.floor(hours / 24), 'day');
}
