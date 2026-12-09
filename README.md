# KW Elite Partners III — Office Hub

Phone-first office app for agents: office calendar, KW South Florida Region events, deadlines, updates, committees and links.

- **Live calendars:** `build/build.mjs` pulls the office Google Calendar (secret iCal link, stored as the `OFFICE_ICS_URL` repo secret) and the region's public calendar every 15 minutes, then republishes the site with GitHub Pages.
- **Deadlines:** add an all-day event titled `DUE: …` or `Deadline: …` to the office calendar. It shows as a countdown and disappears after that day.
- **Celebrations:** the full birthday and start-date list is stored only in the `CELEBRATIONS_JSON` repo secret; the public site gets just today's names.
- **Updates / deadlines / office info:** edit `data/updates.json`, `data/deadlines.json`, `data/office.json`. Each update can have an `until` date and drops off by itself.
