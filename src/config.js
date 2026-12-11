// Event setup — edit here, redeploy, done.
// Time windows decide which event a photo is auto-tagged with, based on when it was taken (IST).
// Guests can always change the event before uploading.
// An event can set different windows per side under `bySide` (the groom's and bride's families
// held Mehendi and Haldi on different schedules). A side without its own entry uses from/to.

// The day the groom's side held Haldi (morning to 5:30 PM) and then Mehendi. TO CONFIRM WITH ANOOP.
const GROOM_DAY = '2026-11-25';
const plusDay = (d) => new Date(Date.parse(d + 'T00:00:00Z') + 86400_000).toISOString().slice(0, 10);
const dayLabel = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).replace(/,? /, ', ');

export const CONFIG = {
  title: 'Anoop weds Sanghmitra',
  subtitle: 'From Kashi to Prayagraj · 24–27 November 2026',

  sides: {
    groom: { label: "Groom's side", place: 'Varanasi' },
    bride: { label: "Bride's side", place: 'Prayagraj' },
    joint: { label: 'Together', place: 'Willow Winds, Prayagraj' },
  },

  events: [
    {
      id: 'mehendi',
      name: 'Mehendi Night',
      when: 'Tue, 24 Nov · 7:00 PM',
      sides: ['groom', 'bride'],
      art: '/art/art-mehendi.webp',
      from: '2026-11-24T06:00:00+05:30',
      to: '2026-11-25T06:00:00+05:30',
      bySide: {
        // Straight after the groom's Haldi, into the night
        groom: { when: `${dayLabel(GROOM_DAY)} · 5:30 PM`, from: `${GROOM_DAY}T17:30:00+05:30`, to: `${plusDay(GROOM_DAY)}T12:00:00+05:30` },
        // Bride's side: all day on the 24th
        bride: { from: '2026-11-24T06:00:00+05:30', to: '2026-11-25T06:00:00+05:30' },
      },
    },
    {
      id: 'haldi',
      name: 'Haldi',
      when: 'Wed, 25 Nov · 11:00 AM',
      sides: ['groom', 'bride'],
      art: '/art/art-haldi.webp',
      from: '2026-11-25T06:00:00+05:30',
      to: '2026-11-26T12:00:00+05:30',
      bySide: {
        // Groom's side: morning until 5:30 PM
        groom: { when: `${dayLabel(GROOM_DAY)} · Morning`, from: `${GROOM_DAY}T06:00:00+05:30`, to: `${GROOM_DAY}T17:30:00+05:30` },
        // Bride's side: all day on the 25th
        bride: { from: '2026-11-25T06:00:00+05:30', to: '2026-11-26T12:00:00+05:30' },
      },
    },
    {
      id: 'shaadi',
      name: 'Shaadi',
      when: 'Thu, 26 Nov · 8:00 PM',
      sides: ['joint'],
      art: '/art/art-shaadi.webp',
      from: '2026-11-26T12:00:00+05:30',
      to: '2026-11-27T04:30:00+05:30',
    },
    {
      id: 'vidai',
      name: 'Vidai',
      when: 'Fri, 27 Nov · 6:00 AM',
      sides: ['joint'],
      art: '/art/art-vidai.webp',
      from: '2026-11-27T04:30:00+05:30',
      to: '2026-11-27T18:00:00+05:30',
    },
  ],

  // Catch-all for photos taken outside every window above
  otherEvent: { id: 'other', name: 'Moments', when: 'Before & after', sides: ['groom', 'bride', 'joint'] },

  limits: {
    maxUploadBytes: 15 * 1024 * 1024,
    maxThumbBytes: 1024 * 1024,
    maxFacesPerPhoto: 80,
    maxMatchResults: 600,
  },
};

export function allEvents() {
  return [...CONFIG.events, CONFIG.otherEvent];
}

/** The time window (and display time) an event has for one side. */
export function windowFor(ev, side) {
  const own = ev.bySide && ev.bySide[side];
  return { when: (own && own.when) || ev.when, from: (own && own.from) || ev.from, to: (own && own.to) || ev.to };
}

/** The event a photo taken at `ts` (ms) on `side` belongs to, or null when it is outside every window. */
export function eventForTime(ts, side) {
  if (!ts) return null;
  for (const ev of CONFIG.events) {
    const w = windowFor(ev, side);
    if (w.from && w.to && ts >= Date.parse(w.from) && ts < Date.parse(w.to)) return ev;
  }
  return null;
}

export function eventById(id) {
  return allEvents().find((e) => e.id === id) || null;
}
