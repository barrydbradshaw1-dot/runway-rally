// The front door. Someone who types the main address (runwayrallymath.com) sees the welcome page first.
// Everyone who came to play goes straight to the game, as before:
//   - a teacher's student link (/#class=CODE), a Brightspace or Google sign-in (/#lti=..., /#google=...),
//     or the welcome page's "I'm a student" button (/#play): any address with a # part
//   - a student already signed in on this device (a saved sign-in code)
//   - the phone apps, the app added to a home screen, and the game shown inside another site (Brightspace)
// A plain script, not a module, so it runs before the page draws anything. It sends nothing anywhere.
(function () {
  function welcomeFirst(w) {
    try {
      var loc = w.location;
      if (loc.pathname !== '/' && loc.pathname !== '/index.html') return false;
      if (loc.hash) return false;
      if (w.Capacitor) return false; // the phone apps
      if (w.document && w.document.querySelector && w.document.querySelector('meta[name="rr-api"]')) return false; // the phone apps' build
      if (w.top !== w.self) return false; // inside Brightspace or another site
      if (w.matchMedia && w.matchMedia('(display-mode: standalone)').matches) return false; // added to a home screen
      if (w.navigator && w.navigator.standalone) return false; // added to an iPhone home screen
      if (w.localStorage.getItem('rr_token')) return false; // signed in on this device
      return true;
    } catch (e) {
      return false; // when in doubt, the game
    }
  }

  globalThis.rrWelcomeFirst = welcomeFirst;
  if (typeof window === 'undefined') return;
  if (welcomeFirst(window)) {
    window.rrLeaving = true;
    window.location.replace('/welcome/');
  } else if (window.location.hash === '#play') {
    // "I'm a student" from the welcome page: open the game and tidy the address bar
    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch (e) {
      /* ignore */
    }
  }
})();
