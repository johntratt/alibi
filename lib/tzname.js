/**
 * The name this browser itself uses for a timezone. Chrome reports many zones by their older
 * names (America/Argentina/Buenos_Aires -> America/Buenos_Aires, Asia/Kolkata -> Asia/Calcutta),
 * in Intl and Temporal alike, so Alibi must report the same name a real browser in that zone would.
 * Unknown zones come back unchanged.
 */
export function browserTzName(tz) {
  if (!tz) return tz;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone || tz;
  } catch {
    return tz;
  }
}

/** Same zone under either name? */
export function sameTz(a, b) {
  return !!a && !!b && browserTzName(a) === browserTzName(b);
}
