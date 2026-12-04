// Taxi quotes for passengers. TAXI_PROVIDER=demo returns clearly marked simulated quotes.
// TAXI_PROVIDER=minicabit is the slot for minicabit's partner API: fill in quoteMinicabit/bookMinicabit
// once minicabit (CMAC Group) provides their API documentation and credentials.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from '../http.js';

const VEHICLES = [
  ['Saloon', 4, 1], ['Estate', 4, 1.1], ['MPV', 6, 1.35], ['Wheelchair accessible', 4, 1.5], ['8-seater', 8, 1.7],
];

function demoQuotes({ pax, miles }) {
  const mi = Math.max(2, Number(miles) || 5);
  return VEHICLES.filter(v => v[1] >= pax).slice(0, 4).map((v, i) => ({
    id: crypto.randomBytes(6).toString('hex'),
    operator: `Demo operator ${i + 1}`,
    vehicle: v[0],
    seats: v[1],
    etaMin: 8 + i * 4,
    price: Math.round((6 + mi * 2.2) * v[2]),
  })).sort((a, b) => a.price - b.price);
}

async function quoteMinicabit() {
  if (!config.taxi.url || !config.taxi.key) throw new HttpError(503, 'Minicabit is not configured. Set MINICABIT_API_URL and MINICABIT_API_KEY.');
  throw new HttpError(501, 'The minicabit adapter needs their partner API documentation. Add the request and response mapping in server/services/taxi.js.');
}

export async function getTaxiQuotes(req) {
  if (config.taxi.provider === 'minicabit') return { provider: 'minicabit', simulated: false, quotes: await quoteMinicabit(req) };
  return { provider: 'demo', simulated: true, quotes: demoQuotes(req) };
}

export async function bookTaxi(quote) {
  if (config.taxi.provider === 'minicabit') await quoteMinicabit();
  return { provider: 'demo', simulated: true, ref: 'DEMO-' + crypto.randomBytes(3).toString('hex').toUpperCase() };
}
