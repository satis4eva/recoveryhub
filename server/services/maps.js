// Geocoding and drive times. Uses Google Maps when GOOGLE_MAPS_KEY is set; otherwise UK postcodes
// via postcodes.io (free, no key) and straight-line distance estimates.
import { config } from '../config.js';

export function haversineMiles(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const R = 3958.8;
  const rad = d => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

const round1 = n => (n == null ? null : Math.round(n * 10) / 10);

async function getJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function geocode(address) {
  if (!address) return null;
  if (config.googleMapsKey) {
    try {
      const j = await getJson(`https://maps.googleapis.com/maps/api/geocode/json?region=uk&address=${encodeURIComponent(address)}&key=${config.googleMapsKey}`);
      const loc = j.results?.[0]?.geometry?.location;
      if (loc) return { lat: loc.lat, lng: loc.lng };
    } catch { /* fall through */ }
  }
  const pc = String(address).toUpperCase().match(/\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/);
  if (pc) {
    try {
      const j = await getJson(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc[1] + pc[2])}`);
      if (j.result) return { lat: j.result.latitude, lng: j.result.longitude };
    } catch { /* no result */ }
  }
  return null;
}

// Returns { miles, minutes, estimated } between two points.
export async function drive(from, to) {
  if (!from || !to || from.lat == null || to.lat == null) return null;
  if (config.googleMapsKey) {
    try {
      const j = await getJson(
        `https://maps.googleapis.com/maps/api/distancematrix/json?units=imperial&departure_time=now` +
        `&origins=${from.lat},${from.lng}&destinations=${to.lat},${to.lng}&key=${config.googleMapsKey}`);
      const el = j.rows?.[0]?.elements?.[0];
      if (el?.status === 'OK') {
        const dur = (el.duration_in_traffic || el.duration).value;
        return { miles: round1(el.distance.value / 1609.34), minutes: Math.max(1, Math.round(dur / 60)), estimated: false };
      }
    } catch { /* fall back to estimate */ }
  }
  const miles = haversineMiles(from, to) * 1.3; // road distance is roughly 30% longer than straight line
  return { miles: round1(miles), minutes: Math.max(1, Math.round((miles / 30) * 60)), estimated: true };
}

export const milesBetween = (a, b) => round1(haversineMiles(a, b) == null ? null : haversineMiles(a, b) * 1.3);
