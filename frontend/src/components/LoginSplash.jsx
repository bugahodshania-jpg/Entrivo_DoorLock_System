import { useEffect, useState } from 'react';
import logo from '../assets/images/entrivo_logo_splash.png';
import '../styles/global/loginSplash.css';

const splashKey = 'entrivo_login_splash';
// Matches the fill and fade in loginSplash.css.
const splashMs = 1900;

/** Fetch the logo early, so it is ready when the next page opens. */
export function preloadLoginSplash() {
  new Image().src = logo;
}

/** Call right before leaving the login page; the next page shows the splash once. */
export function showSplashOnNextPage() {
  window.sessionStorage.setItem(splashKey, '1');
}

/** After signing in: the logo fills with color while the portal loads behind it. */
export default function LoginSplash() {
  const [isShown, setIsShown] = useState(() => window.sessionStorage.getItem(splashKey) === '1');

  useEffect(() => {
    window.sessionStorage.removeItem(splashKey);
    if (!isShown) {
      return undefined;
    }
    const timer = window.setTimeout(() => setIsShown(false), splashMs);
    return () => window.clearTimeout(timer);
  }, [isShown]);

  if (!isShown) {
    return null;
  }

  return (
    <div className="login-splash" role="status" aria-label="Loading Entrivo">
      <div className="login-splash-logo">
        {['is-empty', 'is-fill'].map((layer) => (
          <div key={layer} className={layer} aria-hidden="true">
            <img src={logo} alt="" />
            <span>ENTRIVO</span>
          </div>
        ))}
      </div>
    </div>
  );
}
