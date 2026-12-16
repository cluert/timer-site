# Practice Tracker

A small, dark-themed, mobile-first web app for timing and tracking practice sessions.
Plain HTML/CSS/JS — no build step, no server, no dependencies.

## Features

- **Setup tab** for creating and editing activities → sub-activities (e.g. Weightlifting → Bench press,
  Work → Answering e-mails) and their variables. The **Activities** tab is for practising only; with no
  activities yet, it sends you to Setup. Sub-activities are optional: an activity without them opens
  straight into a practice session recorded against the activity itself.
- **Variables** (number or text, optional unit) recorded with every session. Define them on a single
  sub-activity, or as **shared variables** on an activity so every sub-activity under it gets them —
  values are still recorded separately for each sub-activity.
  New sessions are pre-filled with the last values, and number fields have −/+ buttons.
- **One practice screen per activity**: the session timer at the top, the selected sub-activity's
  variables below it, and the list of sub-activities at the bottom. Tap a
  sub-activity to switch to it; while the timer runs, time is credited to whichever one is selected.
  **Finish** saves an entry for each sub-activity you practised and marks the activity done for today.
  Each sub-activity has at most one entry per day: finishing again adds the time to it, and once a
  day's entry exists its values show in the fields and editing them updates the entry directly.
  In the calendar's day details, each entry has ✎ (edit its values, then Save) and ✕ (delete).
- **Timer phases** (optional, per activity, set up in Setup): each phase has a name, duration, colour
  and alarm sound (chime, beep, bell, buzzer, vibrate only or silent). The timer counts down the current
  phase and shows all phases as coloured buttons; when a phase ends the alarm plays, the timer stops and
  moves to the next phase (wrapping to the first), and waits for you to press Start.
  **+ Add preset** adds a ready-made set of phases: for now **Pomodoro** (Work → Short Rest → Work →
  Short Rest → Work → Long Rest), whose minutes, colour and alarm you can adjust for each kind of phase
  before adding. It can replace the current phases or go after them.
  Phones may hold back the alarm while the screen is off or the browser is in the background; the
  timer keeps the screen awake while it runs to avoid that, where the browser supports it.
- **Done / Skipped** for each activity per day: **Finish & mark today done** on the practice screen marks it done; to mark a day skipped or clear a mark, use the Done / Skipped buttons in the calendar's day details (tap again to clear).
- The timer is timestamp-based, so it keeps counting correctly if the phone locks or the tab
  reloads, and it keeps the screen awake while running (where the browser supports it).
- **Calendar** with completed / partly skipped / skipped days, per-activity filter,
  monthly totals, current streak, and editing of any day's marks.
- **Export / import** a JSON backup.

## Where data is stored

GitHub Pages only serves static files, so the app stores everything in the browser's
`localStorage` on the device. That means:

- Data is private to that device + browser and does **not** sync between devices.
- Clearing site data deletes it. Safari may also clear it if the site isn't opened for
  several weeks — adding it to the Home Screen avoids that.
- Use **Data → Export backup** regularly; **Import** restores it (also how you move to a new phone).

## Publish on GitHub Pages

1. Create a GitHub repository and push these files to it (they belong at the repository root).
2. In the repository, go to **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute the site is at `https://<your-username>.github.io/<repo-name>/`.

On your phone, open that address and use **Share → Add to Home Screen** (iPhone) or
**⋮ → Add to Home screen / Install app** (Android) so it opens full-screen like an app.

## Running locally

Open `index.html` directly in a browser, or serve the folder, for example:

```
python -m http.server 8000
```
