import { useEffect, useState } from 'react';
import { LogIn, ScrollText, Server } from 'lucide-react';
import { LOG_GROUPS, logGroupKeyFromPath } from '../utils/logGroups';

const tabOrder = ['login', 'activity', 'system'];
const tabIcons = { login: LogIn, activity: ScrollText, system: Server };

/** The log group in the address bar, and a way to switch it without reloading. */
export function useLogGroup() {
  const [groupKey, setGroupKey] = useState(() => logGroupKeyFromPath(window.location.pathname));

  useEffect(() => {
    // Back and Forward move between the tabs that were opened.
    const syncWithAddress = () => setGroupKey(logGroupKeyFromPath(window.location.pathname));
    window.addEventListener('popstate', syncWithAddress);
    return () => window.removeEventListener('popstate', syncWithAddress);
  }, []);

  const selectGroup = (key, href) => {
    if (key !== groupKey) {
      window.history.pushState(null, '', href);
      setGroupKey(key);
    }
  };

  return [LOG_GROUPS[groupKey], selectGroup];
}

export default function LogTabs({ activeKey, onSelect }) {
  const portal = window.location.pathname.split('/')[1];
  // Students have no background jobs or sync events of their own.
  const tabs = tabOrder.filter((key) => portal !== 'student' || key !== 'system');

  return (
    <nav className="logs-tabs" aria-label="Log type">
      {tabs.map((key) => {
        const Icon = tabIcons[key];
        const href = `/${portal}/${key}-logs`;
        return (
          <a
            key={key}
            href={href}
            className={key === activeKey ? 'is-active' : ''}
            aria-current={key === activeKey ? 'page' : undefined}
            onClick={(event) => {
              // Leave "open in a new tab" clicks to the browser.
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onSelect(key, href);
            }}
          >
            <Icon size={16} aria-hidden="true" />
            {LOG_GROUPS[key].title}
          </a>
        );
      })}
    </nav>
  );
}
