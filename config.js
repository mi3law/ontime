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
  scriptUrl: '',
  // Where the source code lives; linked in the footer.
  repoUrl: 'https://github.com/mi3law/OnTime',
};
