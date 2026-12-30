// Dates and times in plain words. The PC's scripts and the page (typing or talking to it) read them the same way.

export const whenYmd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const whenDay = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };

// The day a phrase like "tomorrow", "next Wednesday or Thursday", "on the 15th" or "Dec 12" points to, counted from
// `said` (YYYY-MM-DD, the day it was said or written). Code does this, not the model: a model doing date sums gets
// weekdays wrong. '' when the words give no day ("soon", "next week"), so nothing is ever guessed.
const WHEN_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export const WHEN_MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
const WHEN_WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WHEN_NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const whenMonthIndex = s => WHEN_MONTHS.findIndex(n => n.startsWith(s.slice(0, 3)));
export function resolveWhen(phrase, said) {
  const base = whenDay(said); if (!base) return '';
  const p = ` ${String(phrase || '').toLowerCase().replace(/[^\w/-]+/g, ' ').replace(/\s+/g, ' ')} `;
  const add = n => whenYmd(new Date(base.getFullYear(), base.getMonth(), base.getDate() + n));
  // a month and day with no year: the next one from when it was said (up to a month back stays in that year)
  const md = (m, d) => {
    let t = new Date(base.getFullYear(), m, d);
    if (m < 0 || t.getMonth() !== m) return '';
    if ((t - base) / 864e5 < -31) t = new Date(base.getFullYear() + 1, m, d);
    return whenYmd(t);
  };
  let m;
  if ((m = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(p))) { const s = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; const t = whenDay(s); return t && whenYmd(t) === s ? s : ''; }
  if ((m = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/.exec(p))) {
    if (!m[3]) return md(+m[1] - 1, +m[2]);
    const t = new Date(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1] - 1, +m[2]);
    return t.getMonth() === +m[1] - 1 ? whenYmd(t) : '';
  }
  if ((m = new RegExp(`\\b${WHEN_MONTH} (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(p))) return md(whenMonthIndex(m[1]), +m[2]);
  if ((m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)? of ${WHEN_MONTH}\\b`).exec(p))) return md(whenMonthIndex(m[2]), +m[1]);
  if (/\bday after tomorrow\b/.test(p)) return add(2);
  if (/\b(tomorrow|tmrw|tmr)\b/.test(p)) return add(1);
  if (/\b(today|tonight|this (morning|afternoon|evening)|end of (the )?(day|class))\b/.test(p)) return add(0);
  if ((m = /\bin (\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten) (days?|weeks?)\b/.exec(p))) {
    const n = /^\d+$/.test(m[1]) ? +m[1] : WHEN_NUMBERS[m[1]];
    return add(m[2].startsWith('week') ? 7 * n : n);
  }
  // "on the 15th" (not "the 2nd period"): this month, or the next if the 15th has passed
  if ((m = /\bthe (\d{1,2})(?:st|nd|rd|th)\b(?! (period|hour|block|grade|place|unit|chapter|class|time|lab))/.exec(p))) {
    for (let k = 0; k < 3; k++) { const t = new Date(base.getFullYear(), base.getMonth() + k, +m[1]); if (t.getDate() === +m[1] && t >= base) return whenYmd(t); }
    return '';
  }
  if (/\bend of (the |this )?week\b/.test(p)) return add((5 - base.getDay() + 7) % 7);
  // weekdays: "Friday" and "this Friday" are the next one; "next Friday" and "next week, Wednesday or Thursday" fall in
  // next week (weeks start on Monday). With two days named, the earlier one, so a reminder never comes too late.
  const days = [...p.matchAll(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g)].map(x => WHEN_WEEKDAYS.indexOf(x[1]));
  if (!days.length) return '';
  const nextWeek = /\bnext (week|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.test(p);
  const toMonday = (8 - base.getDay()) % 7 || 7;
  return days.map(w => nextWeek ? add(toMonday + (w + 6) % 7) : add((w - base.getDay() + 7) % 7 || 7)).sort()[0];
}

const WHEN_DAYNAME = '(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)';
const WHEN_COUNT = '(?:\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty five|forty-five)';
const WHEN_DATE = new RegExp('\\b(?:(?:on|by|for|due|this coming) )*(?:the day after tomorrow|day after tomorrow'
  + '|(?:tomorrow|today|this)(?: (?:morning|afternoon|evening|night))|tomorrow|today|tonight'
  + `|(?:(?:this|next) )?${WHEN_DAYNAME}(?: (?:morning|afternoon|evening|night))?`
  + `|in ${WHEN_COUNT} (?:days?|weeks?)`
  + `|${WHEN_MONTH} (?:the )?\\d{1,2}(?:st|nd|rd|th)?|(?:the )?\\d{1,2}(?:st|nd|rd|th)? of ${WHEN_MONTH}`
  + '|the \\d{1,2}(?:st|nd|rd|th)(?! (?:period|hour|block|grade|place|unit|chapter|class|time|lab))|\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?)\\b', 'i');
const WHEN_TIME = /\b(?:at |by |around )?(?:(\d{1,2})(?::(\d{2}))? ?(am|pm)|(noon|midnight))\b|\b(?:at|by|around) (\d{1,2})(?::(\d{2}))?\b(?! ?(?:\/|%|percent))/i;
const WHEN_SOON = new RegExp(`\\bin (${WHEN_COUNT}|half an) (minutes?|mins?|hours?)\\b`, 'i');
const WHEN_MINUTES = { ...WHEN_NUMBERS, fifteen: 15, twenty: 20, thirty: 30, 'forty five': 45, 'forty-five': 45, 'half an': 0.5 };
const pad2 = n => String(n).padStart(2, '0');

// "call the dentist friday at 3" -> { title: 'call the dentist', date, time: '15:00', dated: true }. With no day said it is
// today (tomorrow if that time has passed) and dated is false when no day or time was said at all.
export function pullWhen(text, now = new Date()) {
  let rest = ` ${String(text || '').replace(/\b([ap])\.\s?m\b\.?/gi, '$1m').replace(/\s+/g, ' ')} `, time = '', date = '', words = '', loose = false;
  const cut = m => { rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`; };
  const soon = WHEN_SOON.exec(rest);
  if (soon) {
    const n = WHEN_MINUTES[soon[1].toLowerCase()] ?? Number(soon[1]);
    const at = new Date(now.getTime() + n * (/^h/i.test(soon[2]) ? 60 : 1) * 60000);
    date = whenYmd(at); time = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
    cut(soon);
  } else {
    const day = WHEN_DATE.exec(rest);
    if (day) { words = day[0].toLowerCase(); date = resolveWhen(words.replace(/^(?:(?:on|by|for|due|this coming) )*/, ''), whenYmd(now)); if (date) cut(day); }
    const clock = WHEN_TIME.exec(rest);
    if (clock) {
      let h = Number(clock[1] ?? clock[5] ?? (clock[4] ? (/noon/i.test(clock[4]) ? 12 : 0) : NaN));
      const min = Number(clock[2] ?? clock[6] ?? 0), half = (clock[3] || '').toLowerCase();
      if (h <= 23 && min <= 59) {
        // "at 6 in the morning" says which half of the day, like "tomorrow morning" does
        const after = /^\s*(?:in the (morning|afternoon|evening)|at (night))\b/i.exec(rest.slice(clock.index + clock[0].length));
        if (after) { words += ` ${after[1] || after[2]}`; clock[0] += after[0]; }
        if (half) h = h % 12 + (half === 'pm' ? 12 : 0);
        // no am or pm: 1 to 6 means the afternoon, and evening words push 7 to 11 past noon too
        else if (!clock[4] && h >= 1 && !/morning/.test(words) && (h <= 6 || (h < 12 && /night|evening|afternoon/.test(words)))) h += 12;
        // "tonight at 12", "tonight at midnight" or "tonight at 12:30" is the midnight at the end of that night
        if (date && /night/.test(words) && ((h === 12 && !half && !clock[4]) || /midnight/i.test(clock[4] || '') || (h === 0 && half === 'am'))) {
          h = 0;
          const base = whenDay(date);
          date = whenYmd(new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1));
        }
        loose = !half && !clock[4] && h >= 7 && h < 12 && !/morning/.test(words);   // "at 8" with nothing to say which
        time = `${pad2(h)}:${pad2(min)}`;
        cut(clock);
      }
    }
  }
  const dated = Boolean(date || time);
  // "today at 8" said after 8 in the morning is tonight
  if (loose && date === whenYmd(now) && time <= `${pad2(now.getHours())}:${pad2(now.getMinutes())}`) time = `${Number(time.slice(0, 2)) + 12}${time.slice(2)}`;
  if (!date) {
    const passed = time && time <= `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    date = whenYmd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + (passed ? 1 : 0)));
  }
  const title = rest.replace(/\s+/g, ' ').trim().replace(/^(?:(?:to|that|about|on|by|for|at|due|is|,)\s+)+/i, '').replace(/(?:\s+(?:on|by|for|at|due|is|,))+$/i, '').replace(/[\s,.;:!?]+$/, '').trim();
  return { title, date, time, dated, loose, said: Boolean(words) };
}
