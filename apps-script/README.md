# OnTime script (Apps Script)

OnTime's pages run on GitHub Pages, but they never touch a spreadsheet themselves. Every sign-out and sign-in goes to this script, which runs on Google under one account, checks who's asking, and writes to the sheets. It keeps everything in one Google Drive folder that this account owns: the admin sheet and one sheet per class.

Setting it up takes about 15 minutes and needs no programming. You do it once. After that, the only regular jobs are adding staff and admins and, when the code changes, updating the script.

## What the script stores, and who sees what

- **One Drive folder, `OnTime`,** owned by the account that runs the script. In it:
  - **OnTime Admin**, a sheet with four tabs: Signed out now (every student out of class right now, school-wide), Classrooms (one row per class, with its totals), Admins (who gets the admin sheet) and Settings (the late times and the close-out time).
  - **Classes**, a folder with one sheet per class: Summary, Log (every trip), Roster, Days, and one tab per student.
- **Teachers** sign in with their school Google account. Only staff on the staff list (see below) and admins can set up a class. Each teacher sees only their own classes: the script shares each class sheet with its teacher as Editor, and answers a teacher only about their own classes.
- **Teachers and admins** can open the Everyone out page, which shows every student out of class right now. A teacher is anyone with a class in OnTime; admins are everyone listed in the Admins tab.
- **Only admins get the admin sheet.** The script sends its link to admins alone, and shares the whole `OnTime` folder with them, so they can open every sheet.
- **Students** never sign in and see nothing.
- **A second folder, `OnTime (private)`,** in this account's My Drive and shared with no one, holding one sheet: **OnTime Staff (keep private)**. It's the staff list: everyone who may set up classes, each with an optional OnTime password for signing in without Google (see "The staff list"). It's kept apart because the `OnTime` folder is shared with every admin, and protecting a tab only stops edits: anyone who can open a sheet can read all of it, passwords included.
- **Nothing leaves the school's Google account.** The script asks Google whether each sign-in is real (that's the only outside call) and keeps nothing anywhere else. Its settings live in Script properties, never in the code, so no email address or secret is ever in the repository.
- **The sign-in check.** When a teacher signs in, the page gets a token from Google proving who they are (it gives no access to their files). The script checks it with Google, then gives the page its own session, valid for 12 hours, so Google is asked only once per sign-in. A teacher with an OnTime password can sign in with it instead, on a phone that isn't signed in to their school account: the script checks it against the Staff sheet, and Google isn't asked at all.

## Before you start

- **Pick the account.** For the pilot, use your own school account. Before other teachers join, move OnTime to a long-lived school role account, because the script, the folder and every sheet belong to whoever runs it, and stop working when that account is removed (see "Moving to another account").
- **Your Google Workspace admin must allow Apps Script,** and web apps open to "Anyone". If "Anyone" is missing under "Who has access" in step 4, the admin has blocked it; see "If it doesn't work".
- **Have `config.js` open** (in the OnTime repository). You need its `googleClientId` in step 2, and you put the script's address into it in step 6.

Sign in to Google as that account for all the steps below.

## 1. Create the script

1. Go to [script.google.com](https://script.google.com) and click **New project**.
2. Click "Untitled project" at the top and name it `OnTime`.
3. In the editor, select everything in `Code.gs`, delete it, and paste the whole of [`Code.js`](Code.js) from this folder. (It's called `Code.js` in the repository so OnTime's demo can load it too. Paste it into `Code.gs` unchanged.)
4. Click **Project Settings** (the gear on the left) and tick **Show "appsscript.json" manifest file in editor**.
5. Go back to the **Editor** (the `< >` icon), open `appsscript.json`, replace everything in it with [`appsscript.json`](appsscript.json) from this folder, and click **Save** (the disk icon). This sets the time zone (Asia/Kuwait) and lists the permissions the script asks for in step 3.

## 2. Add the script properties

Settings live in the script's properties, never in the code. In **Project Settings**, scroll to **Script properties**, click **Add script property** for each line below, then **Save script properties**.

| Property | Value | Needed? |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | The `googleClientId` value from `config.js`, exactly (it ends in `.apps.googleusercontent.com`). The script accepts only sign-ins made for it. | Required |
| `ALLOWED_DOMAIN` | The part after the @ in your school email, for example `school.test` for `name@school.test`. Only accounts from that domain can sign in. | Recommended |
| `INITIAL_ADMINS` | Your school account and any other admins, comma-separated. `setup` copies them into the Admins tab. | Recommended |

Don't add `SESSION_SECRET`, `FOLDER_ID`, `CLASSES_FOLDER_ID`, `ADMIN_SHEET_ID`, `PRIVATE_FOLDER_ID` or `STAFF_SHEET_ID`: `setup` makes those in the next step.

Changes to these properties apply to the next request at once; you don't need to redeploy.

## 3. Run setup once

1. In the editor, choose **setup** in the function list at the top (next to **Run** and **Debug**), then click **Run**.
2. Google asks you to authorize the script. Choose your account. If Google shows "Google hasn't verified this app", that's because you just wrote it: click **Advanced**, then **Go to OnTime (unsafe)**. Google then lists what the script may do, each with a box to tick. Tick **Select all** (or every box): each one is needed, and here is why:
   - **See, edit, create and delete all your Google Sheets spreadsheets:** to make the admin sheet and the class sheets, and to write every trip into them.
   - **See, edit, create and delete all of your Google Drive files:** to make the `OnTime` and `OnTime (private)` folders, move each new sheet into its folder, and share class sheets with teachers and the `OnTime` folder with admins. The script only ever touches what's in those two folders, but Google has no smaller permission that allows moving and sharing.
   - **Connect to an external service:** to ask Google (`oauth2.googleapis.com`) whether a sign-in is real. It sends nothing anywhere else.
   - **Allow this application to run when you are not present:** for the hourly close-out, which ends trips still open at the end of the day.
   - **See your primary Google Account email address:** so the script knows its own account, and doesn't try to share sheets with itself.
3. Click **Continue** (on older screens, **Allow**). The script runs. The **Execution log** at the bottom shows links to the `OnTime` folder, the `OnTime Admin` sheet, the `OnTime (private)` folder and the `OnTime Staff (keep private)` sheet in it, a line on the staff list and password sign-in, then either "OnTime is set up" or "Still to do: …" with anything missing, such as `GOOGLE_CLIENT_ID`. If you left a box unticked, setup stops and Google asks again: tick every box this time. (Without "Connect to an external service", setup would work but no one could sign in.)

`setup` has made the folder, the admin sheet, and the private folder with the Staff sheet in it (shared with no one), filled in the Admins tab from `INITIAL_ADMINS`, made the session secret, installed the hourly close-out, and shared the folder with the admins (Google emails each of them a link). You can run it again at any time: it keeps what's there and puts back only what's missing, such as a deleted tab or the hourly trigger.

Then add the teachers who will set up classes to the staff list: see "The staff list" below. You can do it now or after going live. Admins (the Admins tab, filled from `INITIAL_ADMINS`) can set up classes without being on it, so you can start right away.

## 4. Deploy it as a web app

1. Click **Deploy** (top right), then **New deployment**.
2. Click the gear next to "Select type" and choose **Web app**.
3. Description: `OnTime v0.3`.
4. **Execute as: Me.** Every request runs as this account, so teachers need no access to the admin sheet or to each other's sheets.
5. **Who has access: Anyone.** (Not "Anyone with Google account".) The pages call the script from GitHub Pages, where Google's own login doesn't reach it; the script checks every request's sign-in itself. Anyone with the address can reach it, but without a school sign-in it answers nothing but errors and the health check in step 5.
6. Click **Deploy**. Copy the **Web app URL**. It ends in `/exec`. That's the script's address.

## 5. Test it

Open the `/exec` address in a private (incognito) window, where you're not signed in. You should see:

```json
{"ok":true,"app":"OnTime","version":"0.3.0"}
```

- A Google sign-in page instead means "Who has access" isn't "Anyone", or your admin doesn't allow it.
- A Google error page ("Script function not found: doGet") means `Code.gs` doesn't hold the whole of `Code.js`: paste it again (step 1), save, and deploy a new version (see "Updating the script").

## 6. Point OnTime at it

Open `config.js` in the OnTime repository and put the address in `scriptUrl`:

```js
  scriptUrl: 'https://script.google.com/macros/s/…/exec',
```

Commit and push. GitHub Pages publishes it within a minute or two. The address is public by design: it's in every page, and the script checks every request itself.

Then open OnTime. If you tried the demo in this browser, it may keep the old `config.js` for up to 10 minutes: if the yellow demo banner and the demo sign-in buttons are still there, wait, or force a reload (Shift and the reload button, or Ctrl+Shift+R; Cmd+Shift+R on a Mac). OnTime is live when the banner is gone and Google's **Sign in with Google** button shows. The demo is still there for showing OnTime to colleagues: **Try the demo** on the landing page opens it, apart from the live classes, and **Leave the demo** in its banner comes back.

Click **Sign in with Google** with your school account, and set up your first class (as an admin, you needn't be on the staff list). The class sheet appears in `OnTime/Classes`, and Google emails the teacher its link. If you're the script's own account, there's no email: the sheet is already yours, in `OnTime/Classes`, and **Open sheet** on the class page opens it.

## Updating the script

When `Code.js` or `appsscript.json` changes in this repository:

1. Paste the new `Code.js` over everything in `Code.gs`. If `appsscript.json` changed too, replace it as well (step 1.5). **Save**.
2. If `appsscript.json` changed, run **setup** once from the editor, so Google can ask for any new permission. Run it too when updating from a version before 0.3.0: it makes the private folder and the Staff sheet in it, or renames 0.2.0's Passwords sheet to the Staff sheet, keeps its rows, and moves it into the folder. Running setup when nothing needs it does no harm.
3. Click **Deploy**, then **Manage deployments**, select the deployment, click the pencil (**Edit**), set **Version: New version**, then **Deploy**.

This keeps the same `/exec` address. Don't use "New deployment" for an update: that creates a new address, and `config.js` would need changing.

## Adding or removing admins

- **To add an admin,** type their email in column A of the admin sheet's **Admins** tab (column B is for a note, such as "Dean, grade 10"). The Everyone out page shows them the admin sheet's link straight away. Then, in the script editor, choose **shareWithAdmins** in the function list and click **Run**: it shares the `OnTime` folder with everyone on the Admins tab, so they can open every class sheet too. Google emails them the link.
- **To remove an admin,** delete their row. They lose the admin sheet's link at once (and Everyone out too, unless they have a class). `shareWithAdmins` never removes anyone, so also remove them from the folder's sharing in Drive (right-click `OnTime`, **Share**).
- An admin's personal Google account (not a school one) can open the folder and the sheets once they're shared with it, if the school allows sharing outside the school. It can't sign in to OnTime's pages: OnTime's sign-in lets only school accounts in. If the school doesn't allow sharing outside, `shareWithAdmins` logs that the share failed and carries on.

## The staff list

Only staff on this list, and admins, can set up a class. Anyone else from the school can still sign in, but the setup page tells them to ask an OnTime admin to add them, and the script refuses to make the class. A teacher taken off the list keeps the classes they already have; they just can't set up new ones. Being on the list shares no sheet with anyone: each class sheet is shared with its own teacher when they set it up, and only admins get the whole `OnTime` folder, every class sheet included. This also keeps students out: they share the teachers' email domain, so without the list any of them could set up a class.

The same list holds OnTime passwords, for staff who use OnTime on a phone (or any device) that isn't signed in to their school Google account. They still sign in as their school email, and see the same classes as with Google.

1. Signed in as the account that runs the script, open **OnTime Staff (keep private)**, in the **OnTime (private)** folder in My Drive (setup's Execution log has its link).
2. Add a row per staff member: their **school email** (column A), and, if you like, a **password** (column B), their **name** as OnTime should show it (column C) and a **note** (column D, for you, such as "Science" or "Phone").
   - The email must be from the school's domain (`ALLOWED_DOMAIN`), and only the first row for an email counts. Capitals and spaces around it don't matter.
   - Leave the password blank for Google sign-in only. A password needs at least 8 characters. Make one up for them, used nowhere else: not their Google password, and not one shared between teachers. Three or four random words are easy to type on a phone.
3. Changes count from each teacher's next request: no one needs to sign in again. Give a teacher their password in person or by a private message. On their phone they open OnTime, tap **Sign in with an OnTime password**, and sign in. On their own phone they can tick **Keep me signed in on this device for 30 days**.

To check the sheet, run **setup** from the editor: the Execution log says how many staff are on the list and how many have a password, and which rows don't work and why (no valid email, another domain, a repeated email, a password that's too short).

- **To change a teacher's password,** type the new one over the old. Every device that signed in with the old one is signed out at its next tap, including ones kept for 30 days. Their Google sign-ins carry on.
- **To take password sign-in away but keep them on the list,** clear their password. **To take them off the list,** delete their row. Either way, devices that used the password are signed out at their next tap.
- **To sign everyone out of password sign-in at once,** clear every password (or change every one).
- **Five wrong passwords** for one email within 10 minutes lock password sign-in for that email for 10 minutes, the right password included; it unlocks by itself. Google sign-in still works meanwhile.
- **Keep the sheet and its folder private.** Don't share either, and don't move the sheet into the `OnTime` folder: everything in that folder is shared with every admin, and every password would be readable. (If it's moved out of `OnTime (private)`, running **setup** puts it back.) If someone else should manage the list too, share this sheet with them alone, not the folder.
- Admins needn't be on the list, but an admin's own row works too (for a password, say): they get the admin sheet as usual.

## Changing the late times or the close-out time

Open the admin sheet's **Settings** tab:

- **Late after (minutes)**, 7 to begin with, and **Very late after (minutes)**, 14. They apply to every class, so "late" means the same thing everywhere. The new values apply from the next sign-in or refresh; a trip's result is fixed when the student comes back, so trips already logged keep theirs. Each class's Summary line shows the new numbers the next time the class opens. Very late must be more than Late; otherwise OnTime uses 7 and 14. The grey **In use** column shows the two late times actually in force.
- **Close-out time**, 17:00. Write it like `17:00` or `5:00 PM` (`4:30pm` and `4:30 p.m.` work too); anything else and OnTime uses 17:00. Every hour, OnTime closes any trip still open after this time, and any left from an earlier day: the trip counts as Very late, the comment reads "Not signed back in (closed automatically)", and it leaves Signed out now. If a teacher just forgot to tap, they tick Excused in the class's Log. If the teacher did tap the student back but the tap was still waiting on the device (Wi-Fi down, laptop closed), it replaces the automatic close with the real time when it arrives, unless the trip was excused or edited in the meantime.

## Moving to another account

Everything belongs to the account that runs the script, so move it to a school role account before other teachers join, and before any staff change, not after:

1. In Drive, make the new account the owner of the `OnTime` folder and everything in it. Changing a folder's owner doesn't change the owner of the files inside it, so do each level:
   - Select the `OnTime` folder itself, **Share**, add the new account, and change its role to **Owner**.
   - Open `OnTime`, select everything in it (the `OnTime Admin` sheet and the `Classes` folder), and do the same.
   - Open `OnTime/Classes`, select every class sheet, and do the same.
   - Do the same for the **OnTime (private)** folder and the **OnTime Staff (keep private)** sheet in it, in the old account's My Drive (they're outside `OnTime` on purpose). Afterwards make sure both are shared with no one else.

   Then check: in Drive's search box, type `owner:` followed by the old account's email. Nothing in `OnTime`, and not the Staff sheet, should be listed. This works directly only within the school's Google Workspace (both accounts in the same domain), and it keeps every sheet's address and every teacher's access.
2. Signed in as the new account, do step 1 (a new project) and step 2. Also add `FOLDER_ID`, `CLASSES_FOLDER_ID`, `ADMIN_SHEET_ID`, `PRIVATE_FOLDER_ID` and `STAFF_SHEET_ID`, copied from the old project's Script properties. (Copying `SESSION_SECRET` as well keeps everyone signed in; without it, everyone just signs in again.)
3. Run **setup** in the new project. It finds the existing folder and sheets, keeps them, and installs the hourly close-out.
4. Do steps 4 to 6: deploy, test, and put the new `/exec` address in `config.js`.
5. In the old project: **Deploy**, **Manage deployments**, **Archive** the old deployment; then open **Triggers** (the clock on the left) and delete the `closeOut` trigger, so the two projects don't both close trips.

## Limits

- **Simultaneous use:** Google runs at most 30 executions of a script at the same time for one account, and every request runs as the script's account. Each tap is one short request, and writes take turns under a lock (about a second each), so this is plenty for a pilot and should hold for a school. During the pilot, open the project's **Executions** page (the list icon on the left) to see how long requests take before every teacher joins.
- **Sign-in checks:** one call to Google per sign-in, out of 100,000 a day. A token that plainly isn't a Google sign-in for OnTime is turned away without one. A password sign-in calls nothing outside; instead, each request from a password session opens the Staff sheet too, a fraction of a second. So does signing in, and opening the setup page, for a teacher who isn't an admin, to check the staff list.
- **Setting up a class** builds every tab, one per student: 10 to 30 seconds for a class of 30, longer for a big one (200 students is the most). If the page says it couldn't reach OnTime while creating a class, trying again is safe: each setup carries an ID, so the script answers with the class it already made (or says it's still making it) rather than making a second sheet.
- **Students added to a Roster tab** get their tabs a few at a time (5 each time the class opens, and the class page asks every 30 seconds), so a long list doesn't hold up every other teacher's taps. Summary catches up once they all have one. The Roster tab is read up to 200 students.
- **Sheet size:** each trip is one row in the class's Log. A Google sheet holds 10 million cells, so a class's sheet lasts for years. A student's tab has room for about 990 trips.
- **One script run lasts at most 6 minutes,** and the hourly close-out takes a second or two.

## If it doesn't work

| What you see | What to do |
| --- | --- |
| "OnTime's script isn't set up yet: add GOOGLE_CLIENT_ID." | Add the `GOOGLE_CLIENT_ID` script property (step 2). |
| "OnTime's script isn't set up yet: run setup in the script editor." | Run **setup** (step 3). If you did, check the Execution log for an error. |
| "OnTime's script can't check sign-ins yet: run setup in the script editor and allow every permission." | A permission was left unticked when setup was authorized (step 3), usually "Connect to an external service". Run **setup** again and tick every box. |
| "OnTime couldn't reach Google to check the sign-in. Try again." | Usually a passing problem: try again. If it happens to everyone all day, open the Executions page and look at the error under "OnTime could not reach Google tokeninfo". |
| "Google didn't confirm this sign-in. Try signing in again." | Usually a sign-in that took too long: sign in again. If it happens every time, `GOOGLE_CLIENT_ID` doesn't match `googleClientId` in `config.js`: copy it again, exactly. |
| "Sign in with your school Google account." | The account isn't from `ALLOWED_DOMAIN`. Check the property is the part after the @ in a school email, with no spaces. |
| "Your sign-in has run out. Sign in again." | Normal after 12 hours. Changes still waiting on the device are sent once the teacher signs in again. |
| "This page is for teachers and administrators." | The account has no class in OnTime and isn't on the Admins tab. Set up a class, or add the email to the Admins tab. |
| "Only staff on OnTime's staff list can set up classes." | Add the teacher's school email to the Staff sheet ("The staff list"). They reload the setup page; no new sign-in is needed. Run **setup** to check the row works. |
| "Password sign-in isn't turned on for OnTime." | No one on the staff list has a working password yet, or setup hasn't made the Staff sheet (a deployment from before 0.2.0). Run **setup**, then give the teacher a password ("The staff list"). |
| "That email and password don't match." | The email has no working password in the Staff sheet, or the password is different. Run **setup** and read its line on password sign-in: it lists rows that don't work. Spaces before and after a password don't count; capitals do. |
| "Too many wrong passwords for this email." | Five wrong tries in 10 minutes. It unlocks by itself within 10 minutes; Google sign-in still works meanwhile. If it keeps happening, someone may be guessing: give the teacher a new password. |
| "Your OnTime password was changed or removed. Sign in again." | Normal after changing or deleting a teacher's row. They sign in with the new password. |
| "OnTime can't open its staff sheet." | The sheet in `STAFF_SHEET_ID` was deleted, or moved to an account the script can't reach. Meanwhile only admins can set up classes and password sign-in is off; Google sign-in and existing classes carry on. Restore it from Drive's **Trash**; otherwise run **setup**, which makes a new, empty one, and add the staff again. |
| "OnTime is busy with another change." | Another request held the lock for over 15 seconds. The class page retries by itself; if it keeps happening, look at the Executions page for slow runs. |
| "OnTime is still creating this class." | The first try at creating it is still building the sheet (a big class takes a while). Wait a minute, then open your classes: it will be there. |
| "The OnTime Admin sheet has no "…" tab." (Classrooms, Signed out now or Admins) | Someone renamed or deleted the tab. **Don't run setup first:** it would make an empty tab, and Classrooms and Signed out now are OnTime's only list of classes and of students out. If it was renamed, rename it back, exactly. If it was deleted, undo (Ctrl+Z, or Cmd+Z on a Mac) right away; otherwise open **File**, **Version history**, **See version history**, pick the last version that has the tab, and **Make a copy**. In the copy, right-click the tab, **Copy to**, **Existing spreadsheet**, and choose `OnTime Admin`. Then, in `OnTime Admin`, delete any empty tab with that name and rename "Copy of …" to the exact original name. |
| The Settings tab is missing | OnTime carries on with 7, 14 and 17:00. Run **setup** to put it back with those values. |
| "This class's sheet has no "…" tab." | Someone deleted or renamed a tab in the class sheet. Rename it back, or restore it from the sheet's **File**, **Version history**. |
| "OnTime can't find this class." | Its row was deleted from the Classrooms tab. Restore it from the admin sheet's version history. |
| The page says it can't reach OnTime | Check `scriptUrl` in `config.js` is the `/exec` address, and that the deployment wasn't archived. Open the address (step 5) to check. |
| A Google sign-in page instead of `{"ok":true,…}` | Set "Who has access" to "Anyone" (Manage deployments, Edit). If "Anyone" isn't offered, see below. |
| Trips stay open after 5 pm | Open **Triggers** (the clock on the left): there should be one `closeOut` trigger, every hour. If not, run **setup** again. Check its runs on the Executions page. |
| An admin can't open the class sheets | Run **shareWithAdmins**. If the Execution log says the share failed, the school may not allow sharing outside the school (for a personal account). |
| A teacher didn't get their class sheet | If the teacher is the script's own account, there's no email: the sheet is already theirs, in `OnTime/Classes`, and **Open sheet** on the class page opens it. Otherwise look on the Executions page for "could not share the class sheet", and share it with them from Drive (`OnTime/Classes`), as Editor. |

**Risk: the school's Workspace admin can turn off Apps Script,** or web apps open to "Anyone". If that happens, OnTime can't work this way. The plan B is to serve the pages from Apps Script itself, open to "Anyone in the school" (see PRD.md, "If the school blocks web apps open to Anyone").

## For developers: the API

Every call is a `POST` to the `/exec` address with a `text/plain` body of JSON (so the browser sends no preflight, which Apps Script can't answer): `{"action": "…", "session": "<token>", "sentAt": "<ISO>", …fields}`. `sentAt` is the page's time (corrected to the script's clock) at the moment this attempt is sent, fresh on every retry. Every answer is JSON: `{"ok": true, "serverTime": "<ISO>", …}` or `{"ok": false, "code": "…", "error": "a plain sentence"}`, never a stack trace. `GET` answers `{"ok": true, "app": "OnTime", "version": "0.3.0"}`.

| Action | Fields | Answer (besides `ok`, `serverTime`) | Who |
| --- | --- | --- | --- |
| `session` | `idToken` (a Google ID token) | `session: { token, expiresAt }`, `user`, `classes`, `thresholds`, `adminSheetUrl` (admins only) | anyone with a school account |
| `passwordSession` | `email`, `password`, `remember?` (`true`: 30 days) | the same as `session` | anyone with a working password in the Staff sheet |
| `me` | | `user`, `classes`, `thresholds`, `adminSheetUrl` (admins only) | signed in |
| `createClass` | `name` (1–80), `room` (0–20), `teacherName` (1–60), `students: [{ name, email }]` (1–200), `requestId?` | `class` | staff on the Staff sheet, and admins |
| `getClass` | `classId` | `class`, `roster: [{ name, email }]`, `open`, `otherOpen`, `thresholds` | the class's teacher |
| `tripOut` | `classId`, `eventId`, `email`, `at` | `trip` | the class's teacher |
| `tripIn` | `classId`, `eventId`, `at` | `trip` (closed) | the class's teacher |
| `tripUpdate` | `classId`, `eventId`, `excused?`, `comment?` (up to 500) | `trip` (closed) | the class's teacher |
| `tripUndo` | `classId`, `eventId`, `reopen?` | `undone: "out" \| "in" \| "none"` | the class's teacher |
| `getOut` | | `rows: [{ eventId, classId, name, email, teacherName, className, room, outAt }]` (oldest first), `thresholds`, `adminSheetUrl` (admins only) | teachers (anyone with a class) and admins |

Shapes:

```
ClassInfo  = { classId, name, room, teacherName, teacherEmail, sheetUrl, studentCount, created }   // created: ISO
Trip       = { eventId, classId, className, name, email, outAt }                                     // outAt: ISO
ClosedTrip = Trip + { inAt (ISO or null), minutes (number or null), result, excused (bool), comment }
Thresholds = { lateMinutes, veryLateMinutes }
User       = { email, name, isAdmin, canCreateClasses }   // canCreateClasses: left out when the Staff sheet won't open
```

- `result` is `"Out"` while the student is out, then `"On time"`, `"Late"` or `"Very late"`. Late from `lateMinutes` (7), very late from `veryLateMinutes` (14): 6:59 is on time, 7:00 late, 14:00 very late. `minutes` has one decimal.
- `canCreateClasses` is true for admins and for staff on the Staff sheet, read on every `session` and `me`, so adding or removing someone counts from their next request. `createClass` from anyone else answers `forbidden`.
- `classes` are the user's classes, newest first. `open` are this class's trips still out; `otherOpen`, the same teacher's other classes'.
- **Retries are safe.** `eventId` is made on the device (`/^[A-Za-z0-9-]{8,64}$/`); a `tripOut` whose ID is already in the Log answers that trip, a `tripIn` on a closed trip answers it as it is, and a repeated `tripUndo` doesn't undo twice. The one exception is a trip closed automatically while the sign-in waited on the device: the sign-in then fills in the real time, unless the trip was excused or edited since.
- **Tap times.** `at` is the tap's time, on the same clock as `sentAt`. The script takes the tap as `at + (its own time − sentAt)`: that keeps how long the tap waited in the outbox and cancels any error in the device's clock. Never later than the script's time; a tap more than 12 hours back, or a request without both times, falls back to `at` if it's within 10 minutes of the script's clock, else the script's own time. A sign-in is never before its sign-out.
- **Setting up a class twice is safe too.** `requestId` (same pattern as `eventId`) is made once per setup attempt and sent again on every retry of it. A retry answers the class that attempt made, or `busy` ("OnTime is still creating this class…") while it's still being built. Without `requestId` (an older page), every call makes a new class.
- `tripUndo` deletes a trip still out (`"out"`), or reopens one signed in within the last 30 minutes (`"in"`); an older or automatically closed trip answers `bad-request`. The page sends `reopen: true` when it undoes a sign-in: such an undo never deletes, so on a trip that is already out it answers `"in"` and changes nothing. Only Late and Very late trips can be excused.
- `getClass` also adds today to the class's Days tab the first time the class opens each day, and brings the Summary rows and student tabs up to date with the Roster tab (at most 5 new tabs per call; Summary is rewritten once every student has one). `roster` holds at most 200 students.
- **Password sessions** are the same token as Google's, with one more signed claim, `p`: a mark (HMAC with `SESSION_SECRET`) of the email and the password it was made with. Every request with one reads the Staff sheet and checks the mark, so a changed or cleared password, or a deleted row, answers `auth` ("Your OnTime password was changed or removed"). A wrong password and an email with no password both answer `auth` with the same message. Five wrong tries for one email within 10 minutes answer `locked` for 10 minutes; the count is in `CacheService`, keyed by a signature of the email. `passwordSession` takes the lock briefly to count tries, so it can answer `busy`.
- Error codes: `auth` (no session, or it ran out: sign in again), `forbidden`, `not-found`, `bad-request`, `already-out`, `not-on-roster`, `busy` (the lock was taken: try again), `locked` (too many wrong passwords for that email), `server`. The page's outbox retries `busy`, `server` and network failures, waits for a new sign-in after `auth`, and drops the rest.

Functions run without a request: `setup()` and `shareWithAdmins()` from the editor, and `closeOut()` from the hourly trigger (safe to run by hand at any time).

`test/apps-script.test.js` runs `Code.js` against the Google stand-in in `dev/google-mock.js` (`npm test`), with made-up classes and students only. The stand-in implements exactly the Apps Script methods listed at the top of `Code.js`; add a method there and to the stand-in together.
