# OnTime

Bathroom passes that keep their own time. OnTime replaces the paper sign-out sheet: the teacher taps a student's name when they leave and taps again when they come back. OnTime keeps the time, shows a live timer for everyone out, turns a student orange, then red, when they're taking too long, and logs every trip to the class's Google Sheet. Teachers and school leaders see everyone out of class right now, across the school, on one page.

No server of our own and no database: static pages on GitHub Pages, one Apps Script web app, and Google Sheets in the school's Google Workspace, which is the only place student data lives. Teachers sign in with their school Google account.

**Try it:** <https://mi3law.github.io/ontime/> (served from the `main` branch). Until the script's address is in [config.js](config.js), the pages run as a [demo](#trying-the-demo), entirely in the browser; after that, the landing page's **Try the demo** button opens it.

- [PRD.md](PRD.md): requirements, and the decisions behind them
- [apps-script/README.md](apps-script/README.md): deploying the script, step by step

## Trying the demo

With no script address in config.js, or with `?demo=1` added to a page's address (for example `https://mi3law.github.io/ontime/?demo=1`, which is where the landing page's **Try the demo** button goes once OnTime is live), OnTime runs as a demo: the real script runs inside the browser, against a stand-in for Google Sheets, with made-up classes, students and trips. In place of Google's button, the landing page has a sign-in button for each demo account:

- **Ms. Rivera:** two classes, with students out right now. She's also an admin, so Everyone out shows her the admin sheet's link.
- **Mr. Chen:** one class. He sees Everyone out too, but not the admin sheet.
- **New Teacher:** no classes yet, to try setting one up.

Under them, **Sign in with an OnTime password** works too: every demo account's password is `ontime-demo`.

Nothing leaves the browser: the demo keeps its data in this browser's storage, apart from any real sign-in. A banner on every page says it's the demo, and its Reset link starts the demo over. Once OnTime is live, the banner also has **Leave the demo**, back to the real landing page.

## Using it

### Signing in

Click **Sign in with Google** and choose your school account. Google tells OnTime who you are and nothing else: OnTime never sees your mail, your Drive or your password. The sign-in lasts 12 hours on that device. **Sign out** ends it sooner; on a shared device, sign out at the end of the day.

**On a phone that isn't signed in to your school Google account,** use an OnTime password instead: tap **Sign in with an OnTime password** under Google's button, type your school email and the password an OnTime admin gave you, and tap **Sign in**. On your own phone, tick **Keep me signed in on this device for 30 days** so you don't type it every day. The password is sent to OnTime once and never kept on the phone. Five wrong passwords within 10 minutes lock password sign-in for your email for 10 minutes (Google sign-in still works). If an admin changes or removes your password, every device that used it is signed out.

After signing in, a teacher with one class goes straight to it, and a teacher with several goes to the class whose block is on now: between blocks, the next of their classes today. After their last class of the day, OnTime opens the last class used on that device or, right after signing in, asks which class. Tap the class name at the top to switch. A teacher with no classes goes to setting one up. That includes an admin with no classes yet: the setup page has **Everyone out** in its header, and the Everyone out page has **Set up a class**.

### Putting OnTime on your phone or computer

OnTime can sit on your phone's home screen, or on your computer with your other apps, with its own stopwatch icon. The icon opens OnTime in a window of its own, without the address bar and tabs, and takes you to your class. It's still the same site: nothing to download from an app store, and nothing to update.

- **iPhone or iPad:** open OnTime in Safari, tap **Share**, then **Add to Home Screen** (scroll down the list if you don't see it), then **Add**.
- **Android phone or tablet:** open OnTime in Chrome, tap the **⋮** menu, then **Add to home screen**, then **Install**.
- **Chromebook, Windows or Mac, in Chrome:** open OnTime, then click the install button at the right end of the address bar (a small screen with an arrow), or open the **⋮** menu, **Cast, save and share**, **Install OnTime**. In Edge: the **…** menu, **Apps**, **Install OnTime**.
  - **Chromebook:** OnTime is in the launcher. Right-click it and choose **Pin to shelf**.
  - **Windows:** OnTime is in the Start menu. For a desktop shortcut, Edge asks after installing; otherwise drag OnTime from the Start menu's list of apps onto the desktop.
  - **Mac:** OnTime is in Launchpad and the Applications folder. While it's open, right-click its icon in the Dock, then **Options**, **Keep in Dock**.
- **Mac, in Safari:** **File**, then **Add to Dock**.

Sign in once in the new window. On an iPhone or iPad, the home-screen OnTime keeps its own sign-in and waiting changes, apart from Safari's. If Google's sign-in window doesn't come back to OnTime there, sign in with an OnTime password instead, or use OnTime in Safari for now, and tell the author (it's on the [still open](PRD.md#still-open) list).

### Setting up a class

Staff on OnTime's staff list, and admins, can set up classes. If the setup page says you're not on the list, ask an OnTime admin to add you, then reload the page.

1. **Class:** its name (for example "English 10, Period 3"), its block (AB 7:30–9:00, CD 9:07–10:40, EF 11:17–12:50 or GH 12:57–2:30), the room (optional; admins see it), and your name as students know it ("Ms. Rivera"). The block is how OnTime knows which class to open: open OnTime during a block, or before it, and it goes straight to that class.
2. **Roster:** paste the students, one per line, from a spreadsheet, the student information system or an email list. Any of these work:
   - `Name<Tab>Email` or `Email<Tab>Name`, as copied from Sheets or Excel. Extra columns, such as ids or grades, are ignored.
   - `Last, First<Tab>Email`, which becomes "First Last".
   - `Name, Email` or `Last, First, Email` (CSV).
   - `Name <email>` or `email (Name)`.

   A header row is skipped. The preview below the box shows each student with a ✓, or what's wrong: no email, not an email, no name, or the same email twice. A student whose email domain differs from the rest gets a warning but stays in. Rows with problems are left out: fix them in the box, or add the student to the Roster tab later.
3. **Create.** OnTime makes the class's Google Sheet, shares it with you (Google emails you the link) and opens the class. Building a sheet with a tab per student takes 10 to 30 seconds, and a few minutes for a very big class. If the connection drops or the page gives up waiting, pressing Create again is safe: OnTime opens the class it already made, or says it's still making it, and never makes a second one.

### Signing students out and in

- **Out:** tap the student's name, or type part of their name and press Enter. They appear under **Out now** with a timer from 0:00. Esc clears the search box.
- **Back:** tap their card under Out now, or their name in the roster.
- The timer's colour says how long they've been out: green, then orange (**Late**) from 7 minutes, then red (**Very late**) from 14. The word is always shown with the colour.
- A second tap on the same student within 2 seconds is ignored, so a double tap can't sign someone out and straight back in. A double tap also can't reach the next student: when the first tap moves the cards or the roster, a second tap at the same spot straight after is ignored. Quick taps on two different students both count.
- The browser tab's title shows how many are out: "(2) OnTime".
- If a student from another of your classes is still out, a line under Out now says so. Tap it to sign them in.

### Late returns

When a student comes back late, the time back is recorded at the tap. Then a small panel opens ("Sam Lee back after 17 min · Very late") with **Excused** and a **Comment** box. Each change is saved as you make it. Only late trips can be excused, and excused trips are counted on their own in the sheet. On a laptop the comment box is ready for typing; Enter or Esc closes the panel and puts you back in the search box.

### Undo and fixing mistakes

Every tap shows a message with **Undo** for 8 seconds (on a laptop, Ctrl+Z or Cmd+Z does the same). For a late return, the panel's own Undo does it. Undo always applies to the most recent tap only. It deletes a sign-out, or reopens a sign-in with the timer still counting from the original time out. Later on, fix any trip in the class sheet's Log tab: the totals follow.

### Slow Wi-Fi and several devices

The screen changes at once. Each tap is saved on the device and sent to the script in the background, in order, until the script confirms it, with the time of the tap itself, even when it's sent much later. The status line says **Saved**, **Saving…** or **Offline: 3 changes waiting**. Nothing is lost if the Wi-Fi drops or the page reloads. If the sign-in runs out with changes still waiting, a banner asks you to sign in again, and then sends them. **Can't reach OnTime** means the device is online but the script isn't answering: see [If it doesn't work](apps-script/README.md#if-it-doesnt-work).

Several OnTime tabs in one browser share the waiting changes, and only one tab sends at a time. Changes belong to the teacher who made them: if someone else signs in on the same device, yours wait (the status line says so) until you sign in there again. Signing out deletes every waiting change on the device, so it asks first.

The class page checks with the script every 30 seconds while it's on screen, so a phone and a classroom laptop signed in as the same teacher stay in step.

### End of the day

Trips still open after the close-out time (17:00), or left from an earlier day, are closed automatically within the hour: Result **Very late**, unexcused, with the comment "Not signed back in (closed automatically)". If you simply forgot to tap, mark the trip excused in the Log.

### The class sheet

Each class has a Google Sheet, "OnTime · *class* · *teacher*", shared with its teacher:

| Tab | What it holds |
| --- | --- |
| Summary | One row per student: days since their last sign-out, sign-outs, late and very late (unexcused), late excused, sign-outs per class day, and the late rates |
| Log | One row per trip: date, student, out, in, minutes, result, excused and comment. The source of every other number: change Excused or Comment here and the rest follows |
| Roster | The class list. Add a row for a new student, or delete the row of one who left (their trips stay). OnTime picks it up the next time the class opens |
| Days | The class days, added the first time the class opens each day. Delete a day the class didn't meet; add one it met without OnTime |
| One tab per student | Their numbers and their trips, newest first |

Summary and the student tabs are formulas over the Log, so they stay right after a hand edit. Summary is protected with a warning, so a stray edit doesn't break it.

## For administrators

Teachers (anyone with a class in OnTime) and everyone on the admin sheet's Admins tab can open **Everyone out** from the header: every student out of class right now, school-wide, longest first, coloured as on the class page, with a search by student, teacher, class or room. It refreshes every 30 seconds. Anyone else sees "This page is for teachers and administrators."

Only admins get the admin sheet: the Everyone out page shows them its link, and the script gives it to no one else. The admin sheet, "OnTime Admin", is in the OnTime folder, which is shared with the admins:

| Tab | What it holds |
| --- | --- |
| Signed out now | One row per student out of class now, with minutes out and status. It updates every minute by itself |
| Classrooms | One row per class: teacher, room, a link to its sheet, students, class days, sign-outs, late totals, how many are out now, and its block (last column). It's also OnTime's list of classes: sorting it is fine, but deleting a row removes that class from OnTime. An admin can type a class's block here (AB, CD, EF or GH) for a class set up before blocks, or to change it |
| Admins | One email address per row. To add an admin, add them here, then run `shareWithAdmins` once from the script editor so they can open every class sheet ([apps-script/README.md](apps-script/README.md)) |
| Settings | Late after (7 minutes), Very late after (14 minutes) and the close-out time (17:00). They apply to every class, so "late" means the same everywhere |

**The staff list** is a separate sheet, "OnTime Staff (keep private)", in a folder of its own, "OnTime (private)", in the My Drive of the account that runs the script: one row per staff member who may set up classes (admins may anyway), each with an optional OnTime password for signing in without Google. Neither is shared, and the sheet isn't in the OnTime folder, so the other admins can't open it and read the passwords: a protected tab of the admin sheet wouldn't do, because protecting a tab only stops edits, not reading. To add a teacher, add a row with their school email, and, if they need one, a password of at least 8 characters used nowhere else. Changing or clearing a password, or deleting the row, signs them out of every device that used the old password. Step by step: [apps-script/README.md](apps-script/README.md#the-staff-list).

## Setting it up

OnTime needs one Apps Script web app, deployed once by the account that will own the data: a school account for the pilot, a school role account before other teachers join.

1. **Deploy the script,** following [apps-script/README.md](apps-script/README.md): create the project, set its script properties (the Google client ID, the school's email domain and the first admins), run `setup` once, and deploy it as a web app. `setup` creates the OnTime folder, the admin sheet, the private Staff sheet and the hourly close-out. Then add the teachers who will set up classes to the Staff sheet.
2. **Point the pages at it:** paste the web app's `/exec` address into `scriptUrl` in [config.js](config.js) and commit. The pages then leave demo mode. GitHub Pages lets browsers keep config.js for up to 10 minutes, so a browser that opened the demo may show it a while longer: force-reload the page (Shift and Reload, or Ctrl+Shift+R / Cmd+Shift+R). You're live when the demo banner is gone and Google's sign-in button shows. The demo stays one click away: **Try the demo** on the landing page.
3. **Publish the pages** with GitHub Pages: in the repository's **Settings**, **Pages**, deploy from the `main` branch, root folder. The site is then at `https://<owner>.github.io/ontime/`. That path is the repository's name, and GitHub Pages treats it as case-sensitive (a repository named `OnTime` would only answer at `/OnTime/`), so keep the repository's name lowercase.

Admins are never written into the code or this repository. They come from the `INITIAL_ADMINS` script property, which `setup` copies into the Admins tab, and from the Admins tab itself. Who may set up a class comes from the private Staff sheet (and the Admins tab), never from the code either.

### The sign-in client

Google sign-in needs an OAuth client, which tells Google which sites may ask teachers to sign in. For now OnTime reuses CensorSearch's Internal client in the school's Google Cloud project: config.js and the script's `GOOGLE_CLIENT_ID` property both hold its client ID, which is public. The client already allows `https://mi3law.github.io` and `http://localhost:8765`, so nothing needs changing. What that means:

- Google's sign-in window says "CensorSearch" until OnTime has a client of its own.
- Because the client is Internal, only the school's Google accounts can sign in. A personal Gmail account can open the admin and class sheets once they're shared with it, but can't sign in to the pages.
- A copy of OnTime on another site needs that site's address added under the client's **Authorized JavaScript origins**, or a client of its own.

### Time zone

Times are in Asia/Kuwait, set in `apps-script/appsscript.json` and on every sheet the script creates. For a school elsewhere, change it there before running `setup`.

## How it's built

| File | What it does |
| --- | --- |
| [index.html](index.html), [src/landing-page.js](src/landing-page.js) | The landing page and sign-in; takes a signed-in teacher to their class |
| [setup.html](setup.html), [src/setup-page.js](src/setup-page.js) | Setting up a class: its details, the roster paste and preview, and creating the sheet |
| [class.html](class.html), [src/class-page.js](src/class-page.js) | The teacher's home: Out now, search, the roster, timers, the late panel and undo |
| [admin.html](admin.html), [src/admin-page.js](src/admin-page.js) | Everyone out now, for teachers and admins; the admin sheet's link for admins only |
| [config.js](config.js) | The only settings: the app and school name, the Google client ID, the script's address, the day's blocks and the source link |
| [styles.css](styles.css), [assets/](assets/) | The look, the same as CensorSearch's and the CAPS AI Terminal Booking page's: school blue, white words, gold for what you can tap, and the school's globe. Mobile-first, large tap targets, and status colours that always come with a word. Also the stopwatch icon, and the app icons drawn from it for home screens and installed apps |
| [manifest.webmanifest](manifest.webmanifest) | What a phone or computer needs to add OnTime as an app: its name, icons, colours and the page its icon opens |
| [src/ui.js](src/ui.js) | What the pages share: start-up, demo mode, the header, sign-in buttons, messages and the sync status |
| [src/api.js](src/api.js) | Talking to the script: the session, requests, and the outbox that keeps taps on the device until the script confirms them |
| [src/signin.js](src/signin.js) | Google's sign-in button; it asks Google only who the teacher is. The OnTime password form is in `ui.js` |
| [src/roster.js](src/roster.js) | The roster paste parser, and the name search and sort |
| [src/timing.js](src/timing.js) | The timing rules (7 and 14 minutes), timers and durations |
| [src/blocks.js](src/blocks.js) | The day's blocks from config.js, and which class to open: the one meeting now, or next |
| [src/class-state.js](src/class-state.js) | A class's open trips, with the changes not yet confirmed on top |
| [apps-script/](apps-script/) | The script (`Code.js`, pasted into the editor's `Code.gs` unchanged), its manifest, and the deploy guide |
| [dev/](dev/) | The demo: a stand-in for Google's services that runs in the browser, and the demo's accounts and sample data. Also [make-icons.sh](dev/make-icons.sh), which draws the app icons |
| [test/](test/) | `node:test` suites: the roster parser, the timing rules, the blocks, the outbox, sign-in, the script against the stand-in, the pages and the script agreeing, and the page scripts in a stand-in browser |

No dependencies and no build step. Every page has a strict Content-Security-Policy that allows only this site, Google's sign-in and the script. The pages must be served over https (or from `localhost`); opened from disk, Google's sign-in refuses them.

## Developing

```bash
python3 -m http.server 8765
```

Then open <http://localhost:8765>. With `scriptUrl` empty in config.js the pages run as the demo, so everything works without deploying the script; with it set, add `?demo=1` to try the demo anyway.

```bash
npm test
```

The tests run offline on made-up data, and on GitHub Actions for every push.

After changing [assets/icon.svg](assets/icon.svg), redraw the app icons (it needs Google Chrome) and commit the PNGs:

```bash
sh dev/make-icons.sh
```

## Privacy

- Student names, emails and trips are student records. They live only in the school's Google Workspace, in a folder owned by the script's account, never in this repository. Nothing goes anywhere else, and there are no analytics.
- A teacher sees their own classes, admins see everything, and students see nothing.
- Signing in asks Google only who the teacher is. The page sends Google's answer once to OnTime's script, which checks it with Google and gives back a sign-in of its own, valid for 12 hours.
- Only staff on the private staff list, and admins, can set up a class, so a student (who shares the teachers' email domain) can't make one and see the Everyone out page.
- An OnTime password, for a device not signed in to the school's Google account, is checked by the script against the private Staff sheet and never kept in the browser.
- The browser keeps only that sign-in (12 hours, or 30 days after a password sign-in that asked to be kept), the taps not yet sent and the last class used. Sign out clears them. The demo also keeps its made-up data in the browser.
- The repository holds only code and settings. The client ID and the script's address are public by design; rosters, exports and admins' email addresses never go in it.
- The pilot runs in one teacher's own classes. Before OnTime goes to other teachers, the school's administration sees it and decides on rollout, including how students are told what counts as late. The colours prompt a conversation; they aren't an automatic consequence.
