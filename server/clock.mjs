// The Mac's clock, asked each time it is needed.
//
// This server stays up for days. The Mac can be carried into another time
// zone while it runs, and a running Node keeps the zone it started in. So a
// time the server writes for him goes by where the Mac is now.
import { readlinkSync } from 'node:fs';

function known(zone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The time zone the Mac is in now, such as America/Chicago. */
export function macZone(link = '/etc/localtime') {
  if (process.env.TZ && known(process.env.TZ)) return process.env.TZ;
  try {
    // The system points this link at its zone and moves it when the Mac moves.
    const zone = /\/zoneinfo\/(.+)$/.exec(readlinkSync(link))?.[1];
    if (zone && known(zone)) return zone;
  } catch {
    // Not a link on this system. The zone Node started with is all there is.
  }
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Two names for one clock, such as Phoenix and Denver in winter. */
export function sameClock(a, b, at = new Date()) {
  if (a === b) return true;
  if (!known(a) || !known(b)) return false;
  const read = (timeZone) => new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at);
  return read(a) === read(b);
}

/** A day and time in words, on the Mac's clock now. */
export function dayAndTime(time, zone = macZone()) {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone }).format(time);
}
