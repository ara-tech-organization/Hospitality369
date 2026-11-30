import { useEffect, useState } from 'react';
import api from '../lib/api';
import { onPublicChange } from '../lib/publicLive';

let cache = null;
let inflight = null;
const subscribers = new Set();
let liveOff = null;

function fetchConfig() {
  inflight = api
    .get('/public/config')
    .then((r) => {
      cache = r.data.config;
      subscribers.forEach((set) => set(cache));
      return cache;
    })
    .catch(() => cache)
    .finally(() => { inflight = null; });
  return inflight;
}

/**
 * Public site configuration (contact info, whether applications are open, upload
 * limits) – fetched once and shared, then kept up to date live when the Super Admin
 * changes settings in the dashboard.
 */
export function usePublicConfig() {
  const [config, setConfig] = useState(cache);
  useEffect(() => {
    subscribers.add(setConfig);
    if (!liveOff) liveOff = onPublicChange('config', fetchConfig);
    if (!cache) (inflight || fetchConfig()).then((c) => c && setConfig(c));
    else setConfig(cache);
    return () => {
      subscribers.delete(setConfig);
      if (!subscribers.size && liveOff) {
        liveOff();
        liveOff = null;
      }
    };
  }, []);
  return config;
}
