// OnTime settings: the only file to edit when deploying. Everything here is public by design: the pages are static and
// anyone can read this file, so it never holds a secret, a roster or anyone's email address.
window.ONTIME_CONFIG = {
  // The app's name, shown in page titles and the header.
  appName: 'OnTime',
  // The school's short name, shown on the landing page.
  schoolName: 'UAS',
  // The school's Internal OAuth client (reused from CensorSearch for now; public, not a secret). Google's sign-in screen
  // names the client's app, so it says "CensorSearch" until OnTime has a client of its own. The script's
  // GOOGLE_CLIENT_ID property must be this same value.
  googleClientId: '640659635830-rthmbg5fvne57fgv39rk508q62qm6hgp.apps.googleusercontent.com',
  // The Apps Script web app's /exec address. Empty: the pages run in demo mode, entirely in the browser.
  // Deploying the script and getting this address: apps-script/README.md.
  scriptUrl: 'https://script.google.com/macros/s/AKfycbwB47BdwyBAAbjkqkzyoGVOM0UKRQT6Di7JFDJdM8t2HK0jSO_xKUEc4-I4X721mnEz/exec',
  // The school day's blocks, in 24-hour times on the school's clock. A teacher picks one when setting up a class, and
  // OnTime then opens that class by itself while it meets (or next, until then). Codes are letters or digits, up to 10.
  blocks: [
    { code: 'AB', start: '7:30', end: '9:00' },
    { code: 'CD', start: '9:07', end: '10:40' },
    { code: 'EF', start: '11:17', end: '12:50' },
    { code: 'GH', start: '12:57', end: '14:30' },
  ],
  // Where the source code lives; linked in the footer.
  repoUrl: 'https://github.com/mi3law/ontime',
};
