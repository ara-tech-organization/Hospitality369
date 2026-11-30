import { useEffect } from 'react';
import '@fontsource-variable/inter'; // self-hosted; only bundled with the sign-in + dashboard code

/**
 * Use the dashboard font (Inter) for the whole document while a dashboard
 * screen is mounted, so drawers, dialogs and toasts – which render in portals
 * outside `.gdash` – match. Removed again when leaving for the public site.
 */
export default function useDashboardFont() {
  useEffect(() => {
    document.body.classList.add('dash-font');
    return () => document.body.classList.remove('dash-font');
  }, []);
}
