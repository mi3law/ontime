# OnTime — PRD

Draft of 15 December 2026, revised the same day with the first [decisions](#decisions), after the first build's review, with the icon for phones and computers, with [blocks](#blocks), with [password sign-in](#password-sign-in) for devices not signed in to the school's Google account, and with a staff list of who may set up a class. Turns the first feature list into a buildable minimum viable product (MVP).

## Overview

OnTime replaces the paper bathroom sign-out sheet. The teacher taps a student's name when they leave and taps again when they come back. OnTime keeps the time, shows a live timer for everyone out, colours students who are taking too long, and logs every trip to the class's Google Sheet. Teachers and school leaders see everyone out of class right now, across the school, on one page.

**Success looks like:**

- Signing a student out or in is one tap (or a few letters and Enter), and the screen responds instantly, even on slow school Wi-Fi.
- No teacher writes down or works out a time: out, in, minutes and late or very late are all automatic.
- A student out too long turns orange, then red, on the teacher's screen and the Everyone out page, without anyone watching a clock.
- Each class has a Google Sheet with per-student totals and rates, plus one tab per student with their trips. It stays correct when a teacher fixes an entry by hand.
- A teacher or administrator opens one page and sees every student out of class now, which class they left and for how long. Administrators also have it as a tab of the admin sheet, which only they can open.
- The same shape as CensorSearch and DocInsight: static pages on GitHub Pages, no build step, no dependencies, Google sign-in with the school account, and the school's Google Workspace as the only place data lives.

## Users and use cases

**Teachers** (main users), on a classroom laptop, Chromebook, iPad or phone:

1. **Set up a class:** sign in, name the class, paste the roster.
2. **Sign a student out:** tap their name, or type part of it and press Enter.
3. **Sign them back in:** tap their card in "Out now". If they're late, mark it excused or add a comment.
4. **Fix a mistake:** Undo right away, or edit the Log in the sheet later.
5. **Look at patterns:** open the class sheet (Summary tab, and one tab per student).
6. **See everyone out:** every student out of class right now, school-wide, on the Everyone out page.

**Administrators** (deans, assistant principals, the front office):

1. See everyone out of class right now, school-wide, and search for a student.
2. Open any class's sheet from the admin sheet's Classrooms tab.

**Students** never sign in and never see OnTime in the MVP. A kiosk mode where students tap themselves is in [Later](#later).

**The pilot** is one teacher's own classes (the author's), with the author's two accounts as the only admins. OnTime goes to the school's administration once it has been used and tested there.

## What changed from the first feature list

| First list | MVP | Why |
| --- | --- | --- |
| Sign-up asks for the teacher's email | Sign-up starts with Google sign-in, and the email comes from Google | The email is verified, nobody can set up a class in someone else's name, and the teacher has to sign in to use the class anyway |
| One class per teacher (implied) | Several classes per teacher, with a class switcher | Most teachers have 4 to 6 sections |
| Late cards carry Excused and Comment buttons | The tap records the return at once; a late return then opens a small panel with Excused and Comment | The time back is when the student walks in, not when the teacher finishes typing. On-time returns stay one tap |
| (none) | Undo for 8 seconds after every tap | One-tap actions need a safety net |
| (none) | Taps are saved on the device first and sent in the background | An Apps Script call takes 1 to 3 seconds, and school Wi-Fi drops |
| (none) | Trips still open at the end of the day are closed automatically, as Very late | Otherwise a forgotten sign-in runs all night and skews the totals |
| "% of sign-outs / number of class days" | Class days are the days the teacher opened that class in OnTime, editable in the sheet | There's no school calendar to read, and this handles block schedules |
| Per-student tabs written by the app | Per-student tabs are live formulas over one Log | One write per tap, and a hand edit in the Log reaches every tab |
| X and Y minutes | 7 and 14 minutes, set school-wide in the admin sheet | "Late" must mean the same in every class for the admin totals to compare |
| Roster entered once | The class sheet's Roster tab stays the roster; edits there reach the app | Students transfer in and out all year |
| (none) | A demo mode that runs entirely in the browser | Try every page, and test it, before the script is deployed |
| (none) | Each class has a block (AB, CD, EF or GH), and opening OnTime goes to the class meeting now, or next | Teachers move between sections all day: the right class should be on screen without a tap |
| Google sign-in only | Google sign-in, or an OnTime password set by the script's account in a private sheet | Some teachers use OnTime on a phone that isn't signed in to their school Google account, and don't want to add it there |

## Architecture

Three parts:

1. **Static pages on GitHub Pages** (`https://mi3law.github.io/ontime/`): HTML, CSS and plain JavaScript, no build step, no dependencies, as in CensorSearch.
2. **One Apps Script web app**, the only thing that reads or writes the sheets. It's deployed with "Execute as: Me" and "Who has access: Anyone", and it checks every request's sign-in itself. For the pilot it runs under the author's school account; before rollout it moves to a school role account (see [Still open](#still-open)).
3. **Google Sheets in one Drive folder** owned by that account: the admin sheet, and one sheet per class.

```
Teacher's browser ──(sign-in: who they are)──▶ Apps Script ──▶ OnTime folder (the script account's Drive)
  class.html, admin.html   ◀──── JSON ────────  checks, locks,    ├─ OnTime Admin (sheet)
  (instant screen, outbox)                      writes            └─ Classes/ (one sheet per class)
```

**Why a script, when CensorSearch reads sheets straight from the browser:**

- Every teacher writes to the admin sheet's "Signed out now" tab. Through the script, all writes happen in one place and one at a time (a script lock), so two teachers tapping at the same moment can't overwrite each other's rows.
- Teachers need no access to the admin sheet or to each other's sheets, and the page never gets permission to open anyone's Drive. It asks Google only who the teacher is.
- The data lives in the school's Workspace, owned by an account that outlives any one teacher.

**Sign-in.** The page shows Google Identity Services' "Sign in with Google" button, which returns an ID token: proof of who the teacher is, with no access to their data. The page sends it once to the script, which checks it with Google (`oauth2.googleapis.com/tokeninfo`): issued for OnTime's client ID, email verified, and from the school's domain when `ALLOWED_DOMAIN` is set. The script then returns its own session token, signed with a secret kept in Script Properties and valid for 12 hours. The page keeps it in localStorage so a reload doesn't need a new sign-in, and sends it with every request. The script checks its signature and expiry itself, so it calls Google only at sign-in. A teacher whose device isn't signed in to their school account can use an OnTime password instead (see [Password sign-in](#password-sign-in)).

**OAuth client.** For now OnTime reuses CensorSearch's Internal OAuth client in the school's Google Cloud project. It already allows `https://mi3law.github.io` and `http://localhost:8765`, so nothing needs changing. Google's sign-in screen says "CensorSearch" until OnTime gets a client of its own. Because the client is Internal, only school accounts can sign in to the pages: the author's personal Gmail can open the admin sheet and the class sheets once they're shared with it, but can't sign in to OnTime's pages.

**Calling the script from GitHub Pages.** The page POSTs JSON as a `text/plain` body, so the browser sends no preflight request (Apps Script can't answer one). Every answer is JSON.

**Speed and the outbox.** The page never waits for the script. A tap changes the screen at once and goes into an outbox kept in localStorage. The outbox sends actions in order and retries until the script confirms each one, and it survives a reload. A status line says "Saved", "Saving…", "Offline: 3 changes waiting", or "Can't reach OnTime: 3 changes waiting" when the device is online but the script keeps failing to answer (for example a deployment no longer open to "Anyone"). Each action carries an ID made on the device, so a retry never logs a trip twice. Times are taken on the device at the tap, and every request also says when it was sent. The script keeps the gap between the two and corrects only for the device's clock, so a tap that waited in the outbox through a Wi-Fi outage keeps its real time, and a device whose clock is wrong still logs the right one. A tap more than 12 hours old, or with no send time, falls back to the script's own clock. When several OnTime tabs are open, only one sends the outbox at a time, and each tap is sent only for the account that made it: if another teacher signs in on the same browser, the first teacher's waiting taps stay until they sign in again.

**Keeping devices in step.** The class page asks the script for the class's state every 30 seconds while it's on screen, and whenever it comes back into view, so a teacher's phone and classroom laptop agree. The page shows the script's state with its own unsent changes on top, so a student just tapped never flickers back. Timers run on the device, corrected to the script's clock, since each answer includes the server time. The Everyone out page refreshes the same way.

**Time zone.** Asia/Kuwait, set in `appsscript.json` and on every sheet the script creates. Change it in `appsscript.json` for a school elsewhere.

**Demo mode.** With no script address in `config.js` (or with `?demo=1` in the address), the pages run the real `apps-script/Code.js` inside the browser, against an in-memory copy of Google Sheets kept in localStorage. It comes with sample classes, students and trips, and with sign-in buttons for made-up demo accounts instead of Google. Every demo account's OnTime password is `ontime-demo`, so password sign-in can be tried too. Nothing leaves the browser. Demo mode is for trying OnTime out, for showing it to colleagues, and for testing the pages without deploying anything. Every page says clearly when it's in demo mode.

**Limits.** Every request runs as the script's account. Google allows that account 30 script runs at once, and the lock makes writes wait their turn (about a second each). That's plenty for a pilot and should hold for a whole school: check the script's Executions page during the pilot before every teacher joins. Sign-in checks use URL fetches, capped at 100,000 a day.

**If the school blocks web apps open to "Anyone".** Plan B is to serve the pages from Apps Script itself, open to "Anyone in the school". Google then handles sign-in and no OAuth client is needed, but the pages are slower and less polished. CensorSearch's script ran open to "Anyone" at this school, so plan A should work.

### Password sign-in

Some teachers use OnTime on a phone that isn't signed in to their school Google account, and don't want to add the account to it. For them the sign-in box has a second way in, folded away under Google's button: **Sign in with an OnTime password**. It works like TerminalTimeshare's teacher passcode, so OnTime still needs no sign-in service of its own:

- **Where passwords live.** In the staff list, "OnTime Staff (keep private)" ([Staff sheet](#staff-sheet-ontime-staff-keep-private)), that `setup()` makes in a folder of its own, "OnTime (private)", in the script account's My Drive, outside the OnTime folder and shared with no one. Not in a protected tab of the admin sheet: protecting a tab only stops edits, so every admin, who can open the admin sheet, could still read every password. One row per staff member: Email · Password (optional) · Name (optional, shown in OnTime) · Note. The script's account (the superadmin) types them, and gives each teacher theirs.
- **Which rows work.** A valid email, from the school's domain when `ALLOWED_DOMAIN` is set, and a password of at least 8 characters. The first row for an email counts. `setup()` logs how many staff are on the list, how many have a password, and which rows don't work.
- **Signing in.** The page sends the email and password once to the script, which compares them with the sheet and answers the same session as a Google sign-in. The password is never stored on the device. "Keep me signed in on this device for 30 days" makes the session last 30 days instead of 12 hours, for a teacher's own phone.
- **Ending it.** Each password session carries a signed mark of the password it was made with, and the script checks it on every request. Changing or clearing a teacher's password, or deleting their row, signs them out of every device that used the password, at their next tap. Their Google sign-ins are unaffected.
- **Guessing.** A wrong password and an email with no password get the same answer ("That email and password don't match"), so the page never tells who has one. Five wrong passwords for one email within 10 minutes lock that email's password sign-in for 10 minutes, the right password included. The count is kept in Apps Script's cache, under a signature of the email rather than the address. Someone guessing can keep a teacher out of password sign-in 10 minutes at a time; Google sign-in still works.
- **Costs.** A password session opens the Staff sheet on each request, a fraction of a second more than a Google session, and never calls Google.

## Data model

### The OnTime folder

Owned by the script's account and shared with the admins as Editors, so they can open every class sheet. It holds the admin sheet and a `Classes` folder. `setup()` shares it with the first admins; after adding an admin later, run `shareWithAdmins()` once from the script editor. If the school's Workspace doesn't allow sharing outside the school, sharing with a personal Gmail fails, and the script logs it and carries on.

### Admin sheet: "OnTime Admin"

1. **Signed out now** (first tab). One row per student out of class right now, school-wide. The script adds the row at sign-out and removes it at sign-in.
   Columns: Student · Student email · Teacher · Class · Room · Out at · Minutes out · Status · Class sheet (link) · Event ID · Class ID (the last two grey, for the script).
   Minutes out and Status are formulas (`NOW()` minus Out at, and the thresholds in Settings). The sheet recalculates every minute, so the tab stays current with nobody touching it. Rows turn orange for Late and red for Very late, as in the app.
2. **Classrooms.** One row per class: Teacher · Teacher email · Class · Room · Sheet (link) · Students · Class days · Sign-outs · Late (unexcused) · Very late (unexcused) · Late excused · Out now · Last sign-out · Created · Class ID · Sheet ID (both grey) · Block.
   The script updates a class's row after each sign-in in that class; Out now is a formula over Signed out now. This tab is also the script's list of classes, found by Class ID: sorting it is fine, but deleting a row removes that class from OnTime. Block comes last so that a tab made before it keeps every other column where it was; the script writes its header the first time it adds a class to such a tab. An admin may type or change a block here (letters and digits; "cd" or "C/D" reads as CD), for example for a class set up before blocks.
3. **Admins.** One email per row (column A), with an optional note (column B). Everyone listed here is an admin: the Everyone out page shows them the admin sheet's link, and `shareWithAdmins()` shares the folder with them. `setup()` fills it in from the `INITIAL_ADMINS` script property (the author's school and personal accounts), so no email address is ever written into the code. To add or remove an admin, edit this tab.
4. **Settings.** Late after (minutes, 7) · Very late after (minutes, 14) · Close-out time (17:00). A grey In use column shows the thresholds in force: the typed values when they make sense (numbers above 0, Very late above Late), else 7 and 14. The Status formulas read it, so the sheet and the pages always agree.

### Staff sheet: "OnTime Staff (keep private)"

In a folder of its own, "OnTime (private)", in the script account's My Drive: outside the OnTime folder, and neither the folder nor the sheet is shared with anyone. `setup()` makes the folder and puts the sheet back in it if it was moved. One tab, Staff: Email · Password (optional; plain text, so leading zeros stay) · Name (optional) · Note, with a note beside the table on what makes a row work and why the sheet stays private. The script reads the first tab whatever its name.

- **Who may set up a class.** Everyone with a working row (a valid email from the school's domain), and the admins on the Admins tab, who needn't be listed. Anyone else from the school can still sign in, and keeps any class they already have, but can't set up a new one: the setup page says so in place of the form, and `createClass` answers `forbidden`. The script reads the sheet on every `session`, `me` and `createClass`, so a change counts from the teacher's next request.
- **Passwords.** A row's password, if it has one that works, is that teacher's OnTime password ([Password sign-in](#password-sign-in)). A blank password means Google sign-in only; a short one doesn't work, but the row still counts as staff.
- **From version 0.2.0,** which called it "OnTime Passwords (keep private)" with a Passwords tab and kept it in `PASSWORDS_SHEET_ID`: the rows already mean the same, and `setup()` renames the sheet and tab, updates the header and note, moves it into the private folder, and moves the ID to `STAFF_SHEET_ID`. Until it runs, the script still finds the sheet.

### Class sheet: "OnTime · <Class> · <Teacher>"

The script creates it at setup, in `Classes`, and shares it with the teacher as Editor. Tabs, in order:

1. **Summary.** A header line with the class, room, teacher, number of class days and the thresholds, then one row per student on the roster:

   | Column | Meaning |
   | --- | --- |
   | Name, Email | From the Roster tab |
   | Days since last sign-out | Calendar days since their latest trip; blank if they've had none |
   | Sign-outs | All their trips |
   | Late (unexcused) | Trips with result Late, not excused |
   | Very late (unexcused) | Trips with result Very late, not excused |
   | Late excused | Late or Very late trips marked excused |
   | Sign-outs per class day | Sign-outs ÷ class days, as a percentage (it can pass 100%) |
   | Late unexcused % | Late (unexcused) ÷ sign-outs |
   | Very late unexcused % | Very late (unexcused) ÷ sign-outs |

   All are formulas over the Log (`COUNTIFS`, `MAXIFS`), so they stay right after a hand edit. The tab is protected with a warning, so a stray edit doesn't break them.

2. **Log.** One row per trip, added by the script, and the source of every other number.
   Columns: Date · Student · Email · Out · In · Minutes · Result · Excused · Comment · Event ID (grey).
   Result reads Out while the student is out, then On time, Late or Very late. Excused is a checkbox. Rows are green while out, orange for Late and red for Very late, in a paler shade when excused. Teachers may change Excused and Comment here, and Summary and the student tabs follow.

3. **Roster.** Name · Email, filled in at setup. To add a student later, add a row. To remove one, delete the row: their trips stay in the Log and their tab stays. The app picks up changes the next time the class opens.

4. **Days.** One row per class day: Date · How (Opened in OnTime, or Added by hand). The script adds today's date the first time the class opens each day. Delete a day the class didn't meet; add one it met without OnTime.

5. **One tab per student**, named "First Last" (with a number added when two students share a name): name and email, the student's Summary numbers, then their trips newest first. The trips are a live `FILTER` of the Log, coloured like the Log. The script makes these tabs at setup, and when a new name appears on the Roster.

## Timing rules

The page, the script and the sheet formulas all apply the same rules, and tests check that they agree:

| Minutes out | While out | Result when back | Colour |
| --- | --- | --- | --- |
| under 7 | Out | On time | Green |
| 7 to under 14 | Late | Late | Orange |
| 14 or more | Very late | Very late | Red |

- The thresholds come from the admin sheet's Settings and apply to every class. A trip's result is fixed when the student comes back.
- Only Late and Very late trips can be excused. Excused trips count only in "Late excused".
- Colour is never the only signal: each card also says "Late" or "Very late" and shows the time.
- **End-of-day close-out.** An hourly trigger closes every trip still open after the close-out time (17:00), and any left from an earlier day. In stays blank, Result becomes Very late (unexcused), Comment reads "Not signed back in (closed automatically)", and the row leaves Signed out now. A student who never came back is the case OnTime exists to catch; if the teacher simply forgot to tap, they mark the trip excused in the Log. A sign-in tapped before the close-out but delivered after it (from the outbox) still counts: it replaces the automatic close with the real time back. The close-out time may be written 24-hour (17:00) or 12-hour (5:00 PM).
- **A class day** is a date on the class's Days tab (above).

## Pages

Four small HTML pages share `config.js`, `styles.css` and the session. They have the school's look, the same as CensorSearch and the CAPS AI Terminal Booking page: school blue (#233e82), white words, gold for what you can act on, and the school's globe beside the name. Out, Late and Very late keep their green, orange and red, as deep fills with bright edges, and the class sheets keep their light colours.

### Landing page (`index.html`)

- With a session in the browser, it goes straight to the class page (the class whose block is on now or next today, else the last one used on that device), or to setup for someone with no classes yet, admins included.
- Otherwise it shows the name, one line ("Automatically timed one tap bathroom passes") and three points:
  - Tap to sign a student out, tap again to sign them back in; time is automatically tracked.
  - Every trip goes into the class's Google Sheet with per-student totals and late rates, so frequent abusers stand out.
  - Teachers and school leaders see everyone out of class right now.
- Two buttons: **Sign in with Google**, and **Set up a class** (the same sign-in, then setup). In demo mode, sign-in buttons for the demo accounts take the Google button's place, with **Reset the demo**. Once the script is live, a third button, **Try the demo**, opens the demo (`?demo=1`), and the demo's banner then has **Leave the demo**.
- Footer: a line on privacy (data stays in the school's Google Workspace, nothing else is collected), a link to the source, and the school's logo.

### Signing in

Signing in has no page of its own: the Google button appears on the landing page, on setup, and in the class page's "sign in again" banner. Under it, folded away, **Sign in with an OnTime password** opens a form: school email, password, "Keep me signed in on this device for 30 days (only on your own device)", and Sign in. It opens by itself when Google's sign-in can't load. A wrong password empties the password box for another try. After sign-in, either way:

- A teacher with one class goes to it. With several, they go to the class whose block is on now, or, between blocks, to the next of their classes today (see [Blocks](#blocks)). After their last class of the day they get the class picker (the last class used on that device comes first). With none, setup, admins included (the pilot teacher is an admin).
- Teachers (anyone with a class) and admins also get an "Everyone out" link in the header.
- Errors are in plain words, reusing CensorSearch's sign-in messages: pop-up blocked, sign-in cancelled, not a school account, the school's settings don't allow the app, OnTime can't be reached.

### Class setup (`setup.html`)

1. **Sign in**, if not already signed in. Someone who isn't on the [staff list](#staff-sheet-ontime-staff-keep-private) (and isn't an admin) sees "Only staff on OnTime's staff list can set up classes" and whom to ask, in place of steps 2 to 4.
2. **Class.** Class name (required, for example "English 10, Period 3"), block (required: one of four large radio buttons, each with its times, none chosen at first), room (optional, shown to admins), and your name as students know it (filled in from Google, for example "Ms. Rivera"). The email is shown but can't be changed.
3. **Roster.** One box to paste into from a spreadsheet, the school's student information system or an email list. One student per line, as any of:
   - `Name<Tab>Email` or `Email<Tab>Name` (copied from Sheets or Excel)
   - `Last, First<Tab>Email`, which becomes "First Last"
   - `Name, Email` (CSV) or `Name <email>`

   A header row (any line with "email" but no email address) is skipped. A preview table below updates as you type, with each student and a ✓, or what's wrong: no email, not an email, no name, or a duplicate. A student whose email domain differs from the rest gets a warning but stays in. "28 students ready." Create works once at least one row is valid. Rows with problems are listed and left out: fix them in the box, or later in the Roster tab.
4. **Create.** The script creates the sheet, shares it with the teacher (Google emails them the link, unless the teacher is the script's own account), adds it to the admin Classrooms tab and answers. The page then opens the class. Building 30 student tabs takes 10 to 30 seconds, so the page shows "Creating your class sheet…" and Create can't be pressed twice. Each attempt carries its own ID, so trying again after a dropped connection opens the class already made instead of making a second one.

### Blocks

The school day has four blocks, set in `config.js` (24-hour times on the school's clock):

| Block | Times |
| --- | --- |
| AB | 7:30–9:00 am |
| CD | 9:07–10:40 am |
| EF | 11:17 am–12:50 pm |
| GH | 12:57–2:30 pm |

- A teacher gives each class its block at setup. The script keeps it in the Classrooms tab's Block column and returns it with the class.
- When OnTime opens without a class in the address (the landing page, or `class.html` on its own), it goes to the teacher's class in the first block of the day that isn't over yet and has one of their classes: the block in session, or the next. A block is over at its end time (9:00 for AB). So at 7:45 a teacher free in AB goes to their CD class, and at 10:45 to their EF class (a student still out from CD shows under "Still out from"). With two classes in that block, it's the one last used on that device, else the first by name.
- After their last class of the day, or with no class given a block, OnTime does as before: the last class used on that device, or the picker right after signing in.
- The time is the device's own time of day, the clock on the classroom wall. A page already open on a class stays on it when the block changes: switching under a teacher mid-tap would be worse than one tap on the class name.
- With no blocks in `config.js`, the setup page doesn't ask and nothing above changes. Changing the blocks means editing `config.js`; the script keeps whatever code the page sends (up to 10 letters or digits), so it needs no new version.

### Class page (`class.html`, the teacher's home)

From the top:

1. **Header:** the class name (tap to switch class or set up another), the sync status, then Open sheet, Everyone out and Sign out together. Each header button has a tooltip on hover or keyboard focus.
2. **Out now:** one card per student out of this class, longest first, each with the name, a timer (m:ss), the status word and the colour. Tap a card to sign the student in. With nobody out it reads "Nobody's out."
   If one of the teacher's other classes still has someone out, a line below says so ("Still out from Period 2: Sam Lee, 48 min"); tap it to sign them in.
3. **Search:** filters the roster as you type, matching any part of the first or last name and ignoring case and accents. With one match, Enter signs that student out, or in if they're out. Esc clears the box, and it also clears after each action. On a laptop the box has focus when the page opens.
4. **Roster:** every student, alphabetical by first name, with large tap targets. A student who is out shows their colour and timer here too, and tapping them signs them in.

What each tap does:

- **Sign out:** the student appears in Out now at 0:00, green. A toast says "Sam Lee signed out · Undo" for 8 seconds.
- **Back on time:** the card leaves. Toast: "Sam Lee back · 6 min · Undo".
- **Back late:** the time back is recorded at the tap, then a panel opens: "Sam Lee back after 17 min · Very late", with **Excused** (a switch), **Comment** (a text box) and **Done**, plus Undo. Each change is saved as it's made. Tapping another student also closes the panel, keeping what was entered.
- **Undo** deletes a sign-out, or reopens a sign-in, with the timer still counting from the original time out.
- A second tap on the same student within 2 seconds is ignored, so a double tap can't sign someone out and straight back in. A second tap on the same spot within 0.7 seconds is ignored too, so a double tap on an Out now card can't sign in the student whose card slides into its place.
- The browser tab's title shows how many are out: "(2) OnTime".
- If the session runs out with changes still waiting, a banner says "Sign in again to send 3 waiting changes". No tap is lost.

### Everyone out page (`admin.html`)

For teachers and admins: anyone with a class in OnTime, and the emails on the Admins tab. Anyone else sees "This page is for teachers and administrators." and a "Set up a class" link. An admin with no classes of their own gets a "Set up a class" link in the header.

- A count line, refreshed every 30 seconds: "14 out of class · 3 late · 1 very late".
- Search by student, teacher, class or room.
- A table (cards on a phone), longest out first: Student · Teacher · Class · Room · Out at · Time out · Status, coloured as everywhere else.
- For admins only, a link to the admin sheet, where Classrooms and the totals live for now. The script sends the sheet's address to admins alone, and the sheet is shared with no one else, so a teacher sees the list but not the sheet.
- Read-only in the MVP.

### On a home screen or desktop

Teachers can add OnTime to a phone's home screen, or install it on a computer or Chromebook, and open it from its own icon like an app. It's the same site in a window of its own, without the address bar and tabs: no app store, nothing to update. README's "Putting OnTime on your phone or computer" has the steps for each device.

- `manifest.webmanifest` gives the name, the icons, the page the icon opens (the landing page, which goes on to the teacher's class) and the colours. Every page links to it, and each page's Content-Security-Policy allows it with `manifest-src 'self'`. Without that, the policy's `default-src 'none'` blocks the manifest and browsers don't offer to install.
- Icons, drawn from `assets/icon.svg` by `dev/make-icons.sh`: 192 and 512 pixels for computers, a white tile with room around the stopwatch for Android (`maskable`: Android crops it to the phone's icon shape), and a white 180-pixel tile for iPhones and iPads (`apple-touch-icon`: iOS fills anything clear with black).
- No service worker and no offline copy: opening OnTime needs a connection, as it does in the browser. Once it's open, the outbox keeps taps through a dropped connection, as before.

## Script API

Every call is a POST to the script's `/exec` address with a `text/plain` body of JSON: `{"action": "…", "session": "…", "sentAt": "…", …}`, where `sentAt` is when the device sent this attempt (see "Speed and the outbox"). Every answer is `{"ok": true, …}` or `{"ok": false, "error": "a plain message", "code": "…"}`, never a stack trace. A GET answers `{"ok": true, "app": "OnTime", "version": "…"}`, to check a deployment.

| Action | Who may call it | What it does |
| --- | --- | --- |
| `session {idToken}` | anyone with a school account | Checks the ID token; returns a session, the user (name, email, whether they're an admin, whether they may set up a class), their classes and the thresholds |
| `passwordSession {email, password, remember?}` | anyone with a working password in the Staff sheet | Checks the password; returns the same as `session`. With `remember: true` the session lasts 30 days |
| `me {}` | anyone signed in | The same user, classes and thresholds, for a page that already has a session |
| `createClass {requestId, name, room, block, teacherName, students}` | staff on the Staff sheet, and admins | Creates and shares the class sheet and registers it; returns the class. `block` is optional: a code such as "CD" (letters and digits, up to 10, kept in capitals). A repeat with the same `requestId` returns the same class (or `busy` while it's still being built) |
| `getClass {classId}` | the class's teacher | Returns the roster, the open trips (this class and the teacher's others), the thresholds and the server time. Adds today to Days, and brings Summary and the student tabs up to date with the Roster (at most 200 students; at most 5 new student tabs per call, so the lock stays short and the rest follow on the next refresh) |
| `tripOut {classId, eventId, email, at}` | the class's teacher | Adds the trip to the Log and to Signed out now |
| `tripIn {classId, eventId, at}` | the class's teacher | Fills in In, Minutes and Result, removes the row from Signed out now, updates the class's Classrooms row; returns the result |
| `tripUpdate {classId, eventId, excused, comment}` | the class's teacher | Sets Excused and Comment |
| `tripUndo {classId, eventId, reopen?}` | the class's teacher | Deletes an open trip, or reopens one closed in the last 30 minutes. With `reopen: true` (the page undoing a sign-in) it never deletes, so a repeated undo can't lose the trip |
| `getOut {}` | teachers (anyone with a class) and admins | Every row of Signed out now, and the server time; the admin sheet's link for admins only |

Error codes: `auth` (no session, or it has run out: sign in again), `forbidden`, `not-found`, `bad-request`, `already-out`, `not-on-roster`, `busy` (the lock was taken: try again), `locked` (too many wrong passwords for that email: wait 10 minutes) and `server`. The outbox retries `busy`, `server` and network failures, waits for a new sign-in after `auth`, and drops anything else, telling the page so it can catch up.

Functions that run without a request:

- `closeOut()`, an hourly trigger ([Timing rules](#timing-rules)). If a class sheet won't open, its trips wait for the next run, for up to 3 days.
- `setup()`, run once from the script editor: it creates the folder, the admin sheet, and the private folder with the Staff sheet in it, fills in Admins, makes the session secret and installs the trigger. It logs how many staff are on the staff list and how many have a password.
- `shareWithAdmins()`, run after adding an admin: shares the folder with everyone on the Admins tab.

## Privacy and policy

- Student names, emails and trips are student records. They live only in the school's Google Workspace, in a folder owned by the script's account: never in the GitHub repository. Nothing goes anywhere else, and there are no analytics.
- Who sees what: a teacher sees their own classes, and who is out of class right now school-wide (name, school email, teacher, class, room and time out, but not their history); admins see everything, the admin sheet included; students see nothing.
- Students share the teachers' email domain, so a student can sign in. They see nothing: only staff on the staff list and admins can set up a class (decision 12), and Everyone out is for teachers with a class and admins.
- The browser keeps only the session (12 hours, or 30 days after a password sign-in that asked to be kept), the outbox of unsent taps and the last class used. It never keeps a password. Sign out clears them, so on a shared device teachers should sign out at the end of the day. Demo mode also keeps its made-up data in the browser.
- The pilot runs in the author's own classes. Before OnTime goes to other teachers, the school's administration sees it and decides on rollout, including how students are told (what counts as late, and that teachers can excuse a trip). The colours prompt a conversation; they aren't an automatic consequence.
- The repository holds only code and settings. The client ID and script address are public by design. Rosters, exports, admin email addresses and passwords never go in it: admins are set in a script property and the Admins tab, staff and passwords in the private Staff sheet.
- OnTime passwords are kept as typed, in a sheet only the script's account can open, as TerminalTimeshare keeps its passcode. Teachers should get a password used nowhere else.

## Non-goals for the MVP

- Students signing themselves out (kiosk mode).
- Destinations other than the bathroom (nurse, office, locker).
- Limits and warnings (one student out at a time, trips per week).
- Email or other alerts.
- A stats page in the app: the sheets are the stats for now.
- Editing the roster, class name or room in the app (use the Roster tab, or ask an admin).
- Co-teachers, archiving a class, a new-year reset.
- Importing rosters from Google Classroom or the student information system.

## Later

Roughly in order of value:

1. **Very late alerts.** Email the deans when a student passes Very late: a 5-minute trigger over Signed out now, sending through Apps Script's MailApp. The MVP is built for this, since every open trip is already in one tab.
2. **Already out in another class.** Warn when signing out a student who is still signed out elsewhere ("Sam has been signed out from Period 2 since 10:02").
3. **A stats page** in the app, per class and school-wide, with trends by period and weekday.
4. **Kiosk mode:** a class page students tap themselves, with the roster but no sheet links.
5. **Class settings in the app:** rename, room, roster, archive.
6. **Destinations and limits.**
7. **Admin actions,** such as signing a student in from the Everyone out page once found.
8. **Co-teachers and substitutes** (for example a substitute link valid for one day).
9. **A new school year:** archive the folder and start fresh.

## Repository, code and tests

```
index.html           landing page and sign-in
setup.html           set up a class
class.html           sign out and sign in (the teacher's home)
admin.html           everyone out now (teachers and admins)
config.js            client ID, script address, school name, the day's blocks (all public)
manifest.webmanifest name, icons and colours for adding OnTime to a home screen or desktop
styles.css
assets/              the school's globe, logo and favicons; the stopwatch icon (icon.svg) and the app icons drawn from it
src/signin.js        Google Identity Services, ID token only
src/api.js           script calls, session, outbox and retries, demo transport
src/roster.js        the roster paste parser and name search
src/timing.js        status, result and timer display
src/blocks.js        the day's blocks, and which class opens when
src/class-state.js   open trips with unsent changes applied
src/ui.js            shared page start-up, header, toasts
src/landing-page.js, src/setup-page.js, src/class-page.js, src/admin-page.js
apps-script/         Code.js (pasted into the editor's Code.gs), appsscript.json, and a README with deploy steps
dev/                 the in-browser Google Sheets stand-in and demo backend, and make-icons.sh
test/                node:test suites
PRD.md, README.md
```

- No dependencies and no build step. Develop with `python3 -m http.server 8765`, as in CensorSearch.
- The script is kept as `Code.js` so the demo can load it as an ordinary script; it's pasted into the editor's `Code.gs` unchanged.
- Tests (`npm test`, also on GitHub Actions):
  - the roster parser, for each format above, junk lines and duplicates
  - the timing rules at their edges (6:59, 7:00, 13:59, 14:00), and `timing.js` and `Code.js` agreeing
  - which class opens at each time of day, at the blocks' edges, and the setup page asking for a block
  - the outbox's order, retries and duplicate protection
  - `Code.js` against the Google stand-in: setup, sign-in (good, wrong client, unverified, wrong domain, expired, forged session), password sign-in (right, wrong, locked out, changed or deleted password), a whole trip, retries, undo, close-out, roster changes, and who may call what

## Milestones

1. **Foundations:** `setup()` making the folder and admin sheet, and a sign-in round trip (page → script → session).
2. **Setup:** the setup page, the roster parser, and creating the class sheet with every tab, formula and colour.
3. **Class page:** roster, search, out and in, timers, colours, the late panel, undo, the outbox and refreshing.
4. **Admin:** the Signed out now and Classrooms tabs kept by the script, and the Everyone out page.
5. **Close-out, demo and polish:** the hourly close-out, demo mode, error states, phone and Chromebook layouts, and the README's setup guide.
6. **Pilot:** the author's own classes, then the school's administration.

**The MVP is done when:**

- a teacher can set up a class from a pasted roster in under 3 minutes;
- signing out and in are one tap each, and the screen changes at once;
- a late return can be excused or given a comment;
- the Summary and student tabs are correct after a week of real use, hand edits included;
- a teacher or admin sees every student out school-wide, coloured, within 30 seconds of the tap;
- losing Wi-Fi loses no taps.

## Decisions

Made 15 December 2026:

1. **Accounts:** the script runs under the author's school account for the pilot. The author's school and personal accounts are the admins, listed in the admin sheet's Admins tab.
2. **Thresholds:** Late from 7 minutes, Very late from 14.
3. **Forgotten sign-ins** count as Very late, unexcused.
4. **OAuth client:** reuse CensorSearch's for now; OnTime gets its own later.
5. **Who may set up a class:** any school account, at first. Replaced by decision 12.
6. **Approval:** none needed for the pilot in the author's own classes. OnTime goes to the administration once it's been used and tested.
7. **An icon on phones and computers:** OnTime is an installable web app (a manifest and icons), not an app-store app. It opens in a window of its own (`display: standalone`), and has no service worker, so no offline copy of the pages.
8. **Look:** the school's, shared with CensorSearch and the CAPS AI Terminal Booking page (school blue, white words, gold for what you can act on, the globe and the same favicons), instead of OnTime's first light look and clock favicon. Dark only, as the other two. The stopwatch stays as the icon on home screens and installed apps (decision 7), where it tells OnTime apart from the school's other tools, and the school's globe is only 180 pixels, too small for an app icon.
9. **Blocks:** every class is in one of four blocks (AB, CD, EF, GH). The setup page asks for it, and opening OnTime goes to the class meeting now, or next.
10. **Password sign-in** for phones not signed in to the school's Google account, like TerminalTimeshare's teacher passcode, rather than a sign-in service of OnTime's own. Passwords go in a separate private sheet, not a protected tab of the admin sheet, because protection only stops edits and every admin can read the admin sheet. Five wrong tries lock an email for 10 minutes; a teacher may stay signed in for 30 days on their own device.
11. **Everyone out:** teachers (anyone with a class in OnTime) and admins can open it. Only admins get the admin sheet.
12. **A staff list:** only staff on it, and admins, may set up a class, so students (who share the teachers' domain) can't. It extends the private Passwords sheet, now "OnTime Staff (keep private)", rather than adding a list to the admin sheet: one row per staff member with an optional password, kept by the script's account, and out of the admins' reach because of the passwords. Teachers taken off it keep their classes.

## Still open

- **A school role account** to own the data and run the script, before other teachers join (CensorSearch's "Moving to another account" has the steps).
- **An OAuth client of OnTime's own,** so Google's sign-in says "OnTime".
- **The school's email domain** for `ALLOWED_DOMAIN`: set it to the part after the @ in the school account.
- **Google sign-in from the home-screen icon on an iPhone or iPad,** before other teachers are told about the icon. Reports differ on whether Google's sign-in window comes back to a web app opened from the home screen on iOS, so try it on a real iPhone or iPad (and an Android phone) with the live site. If it doesn't come back: on iOS 26 and later, teachers add the icon with **Open as Web App** turned off, so it opens in Safari; on earlier versions they use OnTime in Safari. Or OnTime moves to Google's redirect sign-in, which needs a page on the script to come back to. Meanwhile a teacher with an OnTime password (decision 10) can sign in with it there, since it doesn't use Google's window.
