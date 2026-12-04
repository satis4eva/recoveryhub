// Shared UI helpers: escaping, formatting, API calls, maps, photos, signature pad and job cards.
export const $ = s => document.querySelector(s);
export const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const tm = t => (t ? new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
export const dt = t => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
export const kg = n => (n ? `${Number(n).toLocaleString('en-GB')} kg` : '');
export const money = n => `£${Number(n || 0).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export const LB = { quoting: 'Awaiting quotes', awarded: 'Awarded', enroute: 'En route', onscene: 'On scene', loaded: 'Loaded', delivered: 'Delivered', cancelled: 'Cancelled', taken: 'Taken' };
export const STEPS = ['awarded', 'enroute', 'onscene', 'loaded', 'delivered'];
export const PAXN = { none: 'No passengers need transport', with_vehicle: 'Travel with the vehicle to drop-off', other_address: 'Take to a different address' };
export const ZONES = [['fb', 'Front bumper', [50, 6, 120, 24]], ['bn', 'Bonnet', [50, 32, 120, 58]], ['ws', 'Windscreen', [56, 92, 108, 28]], ['rf', 'Roof', [56, 122, 108, 108]], ['rw', 'Rear window', [56, 232, 108, 28]], ['bt', 'Boot or tailgate', [50, 262, 120, 56]], ['rb', 'Rear bumper', [50, 320, 120, 24]], ['nsf', 'Nearside front (left)', [16, 56, 30, 124]], ['nsr', 'Nearside rear (left)', [16, 184, 30, 124]], ['osf', 'Offside front (right)', [174, 56, 30, 124]], ['osr', 'Offside rear (right)', [174, 184, 30, 124]], ['wh', 'Wheels and tyres', null], ['lm', 'Lights and mirrors', null], ['in', 'Interior', null]];
export const DT = ['No damage', 'Scratch', 'Scuff', 'Dent', 'Crack', 'Broken', 'Missing', 'Several, see notes'];

export const cap = s => (s ? String(s)[0].toUpperCase() + String(s).slice(1) : '');
export const pill = s => `<span class="pill s-${h(s)}">${h(LB[s] || s)}</span>`;

export function toast(t) {
  const e = $('#toast');
  e.textContent = t;
  e.classList.add('on');
  clearTimeout(toast.k);
  toast.k = setTimeout(() => e.classList.remove('on'), 3800);
}

// ---------- API ----------
let authToken = null;
try { authToken = localStorage.getItem('rh_token'); } catch { /* storage blocked */ }
export const getToken = () => authToken;
export function setToken(t) {
  authToken = t;
  try { t ? localStorage.setItem('rh_token', t) : localStorage.removeItem('rh_token'); } catch { /* ignore */ }
}
export async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch { /* empty */ }
  if (r.status === 401 && authToken && !path.startsWith('/api/link/')) {
    setToken(null);
    location.href = '/';
  }
  if (!r.ok) { const e = new Error(j.error || `Request failed (${r.status})`); e.status = r.status; throw e; }
  return j;
}

// ---------- text helpers for jobs ----------
export function paxText(j) {
  if (!j.pax) return 'None';
  const go = j.paxGo;
  return `${j.pax} ${j.pax == 1 ? 'person' : 'people'} · ${!go ? 'making their own way' : j.paxNeed === 'other_address' ? 'take to ' + (j.paxDest || 'another address') : 'travel with the vehicle'}${j.paxNotes ? ' · ' + j.paxNotes : ''}`;
}
export function vText(j) {
  const w = j.gvwKg || j.kerbKg;
  if (!w && !j.body) return 'Not recorded';
  return `${w ? `Gross vehicle weight ${kg(j.gvwKg || j.kerbKg)}` : ''}${j.kerbKg && j.gvwKg ? ` (kerb ${kg(j.kerbKg)})` : ''}${j.body ? ' · ' + j.body : ''}${j.fuel ? ' · ' + j.fuel : ''}${j.colour ? ' · ' + j.colour : ''}${j.vehicleSource ? ' · ' + j.vehicleSource : ''}`;
}
export function etaText(j) {
  if (j.etaMin == null) return 'Working out the ETA…';
  const arrive = (j.etaAt || Date.now()) + j.etaMin * 60000;
  const left = Math.max(1, Math.round((arrive - Date.now()) / 60000));
  return `${left} min · about ${tm(arrive)}`;
}
export function cdText(j) {
  const s = Math.max(0, Math.round(((j.quoteClosesAt || 0) - Date.now()) / 1000));
  return s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'closed';
}

// ---------- maps (Leaflet + OpenStreetMap), kept alive across re-renders ----------
const maps = new Map();
const icon = (cls, label) => window.L && L.divIcon({ className: '', html: `<div style="background:${cls};color:#111;font:700 12px Barlow;padding:3px 7px;border-radius:8px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);white-space:nowrap">${label}</div>`, iconSize: null });
export const mapBox = (key, cls = '') => `<div class="map ${cls}" data-map="${h(key)}"></div>`;
// spec: { pickup, drop, truck, pin: (lat,lng)=>void }
export function mountMaps(specs) {
  document.querySelectorAll('[data-map]').forEach(el => {
    const key = el.dataset.map;
    const s = specs[key];
    if (!s) return;
    const pts = [s.pickup, s.drop, s.truck].filter(p => p && p.lat != null);
    if (!window.L) {
      el.innerHTML = `<div class="fallback">Map unavailable.${pts.map(p => ` <a href="https://www.google.com/maps?q=${p.lat},${p.lng}" target="_blank" rel="noopener">${h(p.label || 'Location')}</a>`).join(' ·')}</div>`;
      return;
    }
    let m = maps.get(key);
    if (!m) {
      const box = document.createElement('div');
      box.style.cssText = 'width:100%;height:100%';
      const map = L.map(box, { zoomControl: true, attributionControl: true });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
      m = { box, map, layers: L.layerGroup().addTo(map), fitted: '' };
      maps.set(key, m);
    }
    el.appendChild(m.box);
    m.map.off('click');
    if (s.pin) m.map.on('click', e => s.pin(e.latlng.lat, e.latlng.lng));
    m.layers.clearLayers();
    if (s.pickup?.lat != null) L.marker([s.pickup.lat, s.pickup.lng], { icon: icon('#4ade80', 'Pickup') }).addTo(m.layers);
    if (s.drop?.lat != null) L.marker([s.drop.lat, s.drop.lng], { icon: icon('#f87171', 'Drop-off') }).addTo(m.layers);
    if (s.truck?.lat != null) L.marker([s.truck.lat, s.truck.lng], { icon: icon('#f2a900', 'TOW') }).addTo(m.layers);
    const sig = pts.map(p => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`).join('|') + (s.truck ? '' : '');
    setTimeout(() => {
      m.map.invalidateSize();
      const fitKey = [s.pickup, s.drop].map(p => (p?.lat != null ? `${p.lat.toFixed(4)},${p.lng.toFixed(4)}` : '-')).join('|');
      if (m.fitted !== fitKey) {
        m.fitted = fitKey;
        if (pts.length > 1) m.map.fitBounds(L.latLngBounds(pts.map(p => [p.lat, p.lng])), { padding: [40, 40], maxZoom: 15 });
        else if (pts.length === 1) m.map.setView([pts[0].lat, pts[0].lng], 14);
        else m.map.setView([52.8, -1.6], 6);
      }
    }, 0);
    void sig;
  });
}

// ---------- photos ----------
export function resizeImage(file, max = 1600) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file isn’t an image')); };
    img.src = url;
  });
}

// ---------- signature pad ----------
export function initPad() {
  const cv = $('#pad');
  if (!cv) return;
  const x = cv.getContext('2d');
  x.lineWidth = 3; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#111';
  let down = false;
  cv.dataset.ink = '';
  const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  cv.onpointerdown = e => { down = true; cv.setPointerCapture(e.pointerId); const [a, b] = pos(e); x.beginPath(); x.moveTo(a, b); };
  cv.onpointermove = e => { if (!down) return; const [a, b] = pos(e); x.lineTo(a, b); x.stroke(); cv.dataset.ink = '1'; };
  cv.onpointerup = () => { down = false; };
}
export const padData = () => { const cv = $('#pad'); return cv && cv.dataset.ink ? cv.toDataURL('image/png') : null; };
export const clearPad = () => { const cv = $('#pad'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); cv.dataset.ink = ''; };

export function currentPosition(timeout = 8000) {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null), { enableHighAccuracy: true, timeout, maximumAge: 30000 });
  });
}

// ---------- cards ----------
export function facts(j) {
  const f = [['Pickup', j.pickup.addr], ['Drop-off', j.drop.addr], ['Distance', j.miles ? `${j.miles} miles` : 'Not known yet']];
  f.push(['Customer', j.customer?.phone ? `${j.customer.name} · ${j.customer.phone}` : j.customer?.name || 'Shown once you’re awarded the job']);
  f.push(['Vehicle and weight', vText(j)], ['Condition', (j.cond || []).join(', ') || 'Not specified']);
  f.push(['Passengers', paxText(j) + (j.company && j.paxGo ? ` · recovery company ${j.paxPromised ? 'takes ' + j.paxPromised : 'takes none'}` : '') + (j.paxPicked != null ? ` · ${j.paxPicked} picked up` : '')]);
  f.push(['Notes', j.notes || 'None']);
  if (j.custNotes) f.push(['From the customer', j.custNotes]);
  if (j.custLocationNote) f.push(['Customer location note', j.custLocationNote]);
  return `<div class="facts">${f.map(([l, v]) => `<div><span>${l}</span>${h(v)}</div>`).join('')}</div>`;
}

export function photosCard(j, canAdd, addCtx = '') {
  return `<div class="card"><div class="ch"><h3>Photos</h3>${canAdd ? `<label class="btn sm"><i class="ti ti-camera-plus"></i> Add photos<input type="file" accept="image/*" multiple hidden data-up="${h(addCtx)}"></label>` : ''}</div>
  <div class="ph">${j.photos?.length ? j.photos.map(p => `<figure><a href="${h(p.url)}" target="_blank" rel="noopener"><img src="${h(p.url)}" alt="${h(p.label)}" loading="lazy"></a><figcaption>${h(p.label)} · ${h(p.by)} ${tm(p.at)}</figcaption></figure>`).join('') : '<p class="mut sm">No photos yet.</p>'}</div>
  ${canAdd ? '<p class="mut sm">Photos can be added but not removed.</p>' : ''}</div>`;
}

export function carSvg(z, edit) {
  return `<svg viewBox="0 0 220 372" role="img" aria-label="Vehicle damage diagram"><text x="110" y="12" class="cl">Front</text><g transform="translate(0,18)"><rect x="40" y="0" width="140" height="350" rx="34" class="cb"/>
  ${ZONES.filter(x => x[2]).map(([k, l, [x, y, w, ht]]) => `<rect data-zr="${k}" ${edit ? `data-a="zfocus" data-z="${k}"` : ''} x="${x}" y="${y}" width="${w}" height="${ht}" rx="6" class="zr${z[k] && z[k] !== 'No damage' ? ' dmg' : ''}"><title>${l}: ${h(z[k] || 'No damage')}</title></rect>`).join('')}</g></svg>`;
}

export function damageView(j) {
  const d = j.damage;
  if (!d) return '<p class="mut sm">Not filled in yet. The driver completes it on scene, before the customer signs.</p>';
  const hit = ZONES.filter(([k]) => d.zones[k] && d.zones[k] !== 'No damage');
  return `<div class="dv"><div class="car sm">${carSvg(d.zones)}</div><div>${hit.length ? `<ul>${hit.map(([k, l]) => `<li><b>${l}</b>: ${h(d.zones[k])}</li>`).join('')}</ul>` : '<p><b>No damage recorded</b></p>'}
  <p class="sm">${d.noPhotos ? '<span class="tag warn">Photos not possible</span> ' : ''}${d.dirty ? '<span class="tag warn">Dirty or wet, damage may be hidden</span> ' : ''}<span class="tag blue">${h(d.light)}</span></p>
  <p class="sm mut">Fuel ${h(d.fuel || 'not recorded')} · mileage ${h(d.mileage || 'not recorded')} · keys ${h(d.keys || 'not recorded')}${d.items ? ' · items left: ' + h(d.items) : ''}</p>${d.notes ? `<p class="sm">${h(d.notes)}</p>` : ''}
  <p class="mut sm">By ${h(d.by)} at ${tm(d.at)}${j.signatures?.collect ? ' · locked' : ''}</p></div></div>`;
}
export const damageCard = j => `<div class="card"><div class="ch"><h3>Damage sheet</h3></div>${damageView(j)}</div>`;

export function sigBox(j, stage, actions = '') {
  const s = j.signatures?.[stage];
  let b;
  if (s?.signed) b = `<img src="${h(s.img)}" alt="Signature of ${h(s.name)}" class="sig"><div class="sm"><b>${h(s.name)}</b>${s.site ? ' · ' + h(s.site) : ''}${s.role ? ' · ' + h(s.role) : ''} · ${tm(s.at)}${s.remote ? ' · signed remotely' : ''}</div>${s.lat != null ? `<div class="mut sm">GPS ${s.lat.toFixed(5)}, ${s.lng.toFixed(5)}</div>` : ''}${s.flagged ? `<div class="mut sm">Was flagged: ${h(s.flagged)}</div>` : ''}${s.newDamage ? `<div class="note bad sm">New damage at delivery: ${h(s.newDamage)}</div>` : ''}`;
  else if (s?.flagged) b = `<div class="note warn"><i class="ti ti-flag"></i> Flagged: ${h(s.flagged)}. ${stage === 'collect' ? 'The customer has a link to sign.' : 'Waiting for the drop-off site to confirm.'}</div>${actions}`;
  else b = '<p class="mut sm">Waiting for signature</p>';
  return `<div class="sigb"><h4>${stage === 'collect' ? 'Collection' : 'Delivery'} signature</h4>${b}</div>`;
}
export const sigBlock = (j, actC = '', actD = '') => `<div class="card"><div class="ch"><h3>Signatures</h3></div><div class="sigs">${sigBox(j, 'collect', actC)}${sigBox(j, 'deliver', actD)}</div></div>`;

export const noteList = j => (j.deliveryNotes?.length ? `<ul class="log">${j.deliveryNotes.map(n => `<li><time>${tm(n.at)}</time><b>${h(n.by)}</b> · ${h(n.text)}</li>`).join('')}</ul>` : '<p class="mut sm">No delivery notes yet.</p>');
export const notesCard = (j, canAdd) => `<div class="card"><div class="ch"><h3>Delivery notes</h3><span class="mut sm">Notes can be added but not edited</span></div>${noteList(j)}
  ${canAdd ? `<form class="form" data-f="note" data-v="${j.id}" style="margin-top:10px"><label>Add a note<textarea name="t" rows="2" required placeholder="Parked in bay 4 at the rear. Keys posted through the office letterbox."></textarea></label><div><button class="btn sm">Add note</button></div></form>` : ''}</div>`;

export function changesBlock(j, canDecide) {
  if (!j.changes?.length) return '';
  return `<div class="card"><div class="ch"><h3>Change requests</h3></div>${j.changes.map(c => `<div class="chg"><div><b>${h(c.type)}</b>: ${h(c.text)}${c.amount ? ` · +${money(c.amount)}` : ''}<div class="mut sm">${h(c.by)} · ${dt(c.at)}</div></div>
  ${c.status === 'pending' ? (canDecide ? `<div class="acts"><button class="btn sm pri" data-a="decide" data-v="${c.id}" data-r="approved">Approve</button><button class="btn sm" data-a="decide" data-v="${c.id}" data-r="rejected">Reject</button></div>` : '<span class="tag warn">Waiting for the control room</span>')
    : `<span class="tag ${c.status === 'approved' ? 'ok' : 'bad'}">${c.status === 'approved' ? 'Approved' : 'Rejected'}</span>`}</div>`).join('')}</div>`;
}

export const logBlock = j => `<div class="card"><details><summary>Audit log (${j.audit.length}) · can’t be edited or deleted</summary><ul class="log">${[...j.audit].reverse().map(l => `<li><time>${dt(l.at)}</time><b>${h(l.who)}</b> · ${h(l.what)}</li>`).join('')}</ul></details></div>`;

export const steps = (j, vertical) => `<ol class="steps${vertical ? ' v' : ''}">${STEPS.map((s, n) => `<li class="${n <= STEPS.indexOf(j.status) ? 'done' : ''}">${LB[s]}</li>`).join('')}</ol>`;
export const etaChip = j => (['enroute', 'loaded'].includes(j.status) ? `<span class="eta"><i class="ti ti-clock"></i>${h(etaText(j))} ${j.status === 'enroute' ? 'to pickup' : 'to drop-off'}</span>` : `<span class="eta">${h(LB[j.status])}</span>`);
export const mapSpec = (j, pin) => ({ pickup: { ...j.pickup, label: 'Pickup' }, drop: { ...j.drop, label: 'Drop-off' }, truck: ['enroute', 'onscene', 'loaded'].includes(j.status) && j.truckPos ? j.truckPos : null, pin });
