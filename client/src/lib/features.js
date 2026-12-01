/**
 * Feature switches for the website and dashboard.
 * Refer & Earn is ON by default. To switch it off, set VITE_FEATURE_REFERRALS=false in client/.env
 * and FEATURE_REFERRALS=false in server/.env, then rebuild.
 */
export const REFERRALS_ENABLED = import.meta.env.VITE_FEATURE_REFERRALS !== 'false';
