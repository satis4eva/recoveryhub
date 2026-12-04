// Vehicle lookup by registration: DVLA Vehicle Enquiry Service (free) for make, colour, fuel and
// plated gross weight, plus an optional paid spec provider for model and weights. If nothing is found,
// the control room picks a vehicle type and gets typical weights.
import { config } from '../config.js';

export const VEHICLE_TYPES = [
  // name, typical kerb kg, typical gross vehicle weight kg
  ['Small car', 1100, 1500],
  ['Family car or estate', 1450, 1950],
  ['SUV or 4x4', 2000, 2600],
  ['Electric car', 1900, 2400],
  ['Small van', 1400, 2100],
  ['Large van (3.5t)', 2100, 3500],
  ['Minibus', 2600, 4000],
  ['Motorbike', 220, 400],
];

export const normaliseReg = r => String(r || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const title = s => (s ? String(s).toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : null);
const dig = (o, path) => path.split('.').reduce((a, k) => (a == null ? a : a[k]), o);

function bodyFromDvla(d) {
  const ta = String(d.typeApproval || '').toUpperCase();
  if (ta.startsWith('N1')) return (d.revenueWeight || 0) >= 3000 ? 'Large van (3.5t)' : 'Small van';
  if (ta.startsWith('L')) return 'Motorbike';
  if (ta.startsWith('M2')) return 'Minibus';
  if (String(d.fuelType).toUpperCase() === 'ELECTRICITY') return 'Electric car';
  if (ta.startsWith('M1')) return 'Family car or estate';
  return null;
}

export async function lookupVehicle(rawReg) {
  const reg = normaliseReg(rawReg);
  const out = { reg, found: false, sources: [], configured: Boolean(config.dvlaKey || config.spec.url) };
  if (!reg) return out;

  if (config.dvlaKey) {
    try {
      const r = await fetch('https://driver-vehicle-licensing.api.gov.uk/vehicle-enquiry/v1/vehicles', {
        method: 'POST',
        headers: { 'x-api-key': config.dvlaKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ registrationNumber: reg }),
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) {
        const d = await r.json();
        Object.assign(out, {
          found: true, make: title(d.make), colour: title(d.colour), fuel: title(d.fuelType),
          year: d.yearOfManufacture || null, gvw: d.revenueWeight || null, body: bodyFromDvla(d),
        });
        out.sources.push('DVLA');
      }
    } catch (e) { out.dvlaError = String(e.message || e); }
  }

  if (config.spec.url) {
    try {
      const headers = { Accept: 'application/json' };
      if (config.spec.keyHeader) headers[config.spec.keyHeader] = config.spec.key;
      const url = config.spec.url.replace('{reg}', encodeURIComponent(reg)).replace('{key}', encodeURIComponent(config.spec.key));
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      const map = Object.fromEntries(
        config.spec.map.split(',').map(s => s.split('=').map(x => x.trim())).filter(p => p.length === 2 && p[0]));
      let any = false;
      for (const [field, path] of Object.entries(map)) {
        const v = dig(j, path);
        if (v == null || v === '') continue;
        out[field] = ['kerb', 'gvw', 'year'].includes(field) ? Math.round(Number(v)) || null : String(v);
        any = true;
      }
      if (any) { out.found = true; out.sources.push('spec'); }
    } catch (e) { out.specError = String(e.message || e); }
  }

  if (out.found && out.body && (!out.gvw || !out.kerb)) {
    const t = VEHICLE_TYPES.find(v => v[0] === out.body);
    if (t) {
      if (!out.gvw) { out.gvw = t[2]; out.gvwEstimated = true; }
      if (!out.kerb) { out.kerb = t[1]; out.kerbEstimated = true; }
    }
  }
  out.source = out.found ? `registration lookup${out.gvwEstimated || out.kerbEstimated ? ' with typical weights' : ''}` : null;
  return out;
}

// Typical maximum load by truck type, used for the overweight check on quotes.
export function truckCapacity(type) {
  const t = String(type || '');
  if (/HGV/i.test(t)) return 18000;
  if (/12t/i.test(t)) return 6000;
  if (/7\.5t/i.test(t)) return 3000;
  if (/spectacle|lift/i.test(t)) return 2500;
  return 1800;
}
