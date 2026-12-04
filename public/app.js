// RecoveryHub frontend. Views by role (control, company, driver) and by link (quote alert, customer, site).
import {
  $, h, tm, dt, kg, money, LB, PAXN, ZONES, DT, pill, toast, api, getToken, setToken, paxText, vText, etaText, cdText,
  mapBox, mountMaps, resizeImage, initPad, padData, clearPad, currentPosition, facts, photosCard, carSvg, damageView,
  damageCard, cap, sigBox, sigBlock, noteList, notesCard, changesBlock, logBlock, steps, etaChip, mapSpec,
} from './ui.js';

const SCALES = [0.9, 1, 1.15, 1.3, 1.5];
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
const savedScale = Number(store.get('rh_scale'));
const ym = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthRange = m => { const [y, mo] = m.split('-').map(Number); return { from: new Date(y, mo - 1, 1).getTime(), to: new Date(y, mo, 1).getTime() }; };
const S = { platOwner: 'client', doc: null, invF: { month: '', companyId: '', status: '' }, repF: { preset: 'month', from: '', to: '', companyId: '', status: '' }, stmtMonth: ym(), scale: SCALES.includes(savedScale) ? savedScale : 1, cfg: null, user: null, link: null, data: {}, sel: null, ctab: 'incidents', ptab: 'alerts', sort: 'price', modal: null, busy: false, creds: null, taxi: null, geoMsg: '', otp: null };
let MAPS = {};
const path = location.pathname.split('/').filter(Boolean);
const linkKind = { q: 'alert', c: 'customer', s: 'site' }[path[0]];
const linkToken = linkKind ? path[1] : null;
const sheetMode = new URLSearchParams(location.search).has('sheet');

// ---------- data ----------
async function refresh() {
  if (linkToken) { S.link = await api('GET', `/api/link/${linkToken}`); return; }
  if (!S.user) return;
  if (S.user.role === 'control') {
    const l = await api('GET', '/api/incidents');
    S.data.incidents = l.incidents; S.data.stats = l.stats;
    if (S.ctab === 'incidents' && S.sel && S.sel !== 'new') S.data.detail = await api('GET', `/api/incidents/${S.sel}`);
    if (S.ctab === 'companies') S.data.companies = await api('GET', '/api/companies');
    if (S.ctab === 'messages') S.data.messages = await api('GET', '/api/messages');
    if (S.ctab === 'users') S.data.users = await api('GET', '/api/users');
    if (['invoices', 'reports'].includes(S.ctab) && !S.data.companies) S.data.companies = await api('GET', '/api/companies');
    if (S.ctab === 'invoices') {
      const q = new URLSearchParams();
      if (S.invF.month) { const r = monthRange(S.invF.month); q.set('from', r.from); q.set('to', r.to); }
      if (S.invF.companyId) q.set('companyId', S.invF.companyId);
      if (S.invF.status) q.set('status', S.invF.status);
      S.data.invoices = await api('GET', `/api/invoices?${q}`);
    }
    if (S.ctab === 'reports') S.data.report = await api('GET', `/api/reports?${repQuery()}`);
    if (S.ctab === 'settings') S.data.settings = await api('GET', '/api/settings');
    if (S.ctab === 'incidents') S.data.gwAvail = (await api('GET', '/api/gateways/available')).gateways;
    if (S.ctab === 'platform' && S.user.isPlatform) {
      S.data.plat = await api('GET', '/api/platform/payments');
      S.data.gateways = (await api('GET', `/api/platform/gateways?owner=${encodeURIComponent(S.platOwner)}`)).gateways;
    }
  } else if (S.user.role === 'company') {
    if (S.ptab === 'alerts') S.data.alerts = await api('GET', '/api/portal/alerts');
    if (S.ptab === 'jobs') S.data.jobs = await api('GET', '/api/portal/jobs');
    if (S.ptab === 'fleet') { S.data.fleet = await api('GET', '/api/portal/fleet'); S.data.me = await api('GET', '/api/portal/company'); }
    if (S.ptab === 'invoices') S.data.myInvoices = await api('GET', '/api/portal/invoices');
    if (S.ptab === 'jobs') S.data.gwAvail = (await api('GET', '/api/gateways/available')).gateways;
  } else if (S.user.role === 'driver') {
    S.data.job = (await api('GET', '/api/driver/job')).job;
    syncGps();
  }
}
const reload = async () => { await refresh(); render(); };

// ---------- render ----------
function render() {
  MAPS = {};
  $('#top').innerHTML = vTop();
  let main;
  if (linkToken) main = !S.link ? '<div class="empty">Loading…</div>' : S.link.kind === 'alert' ? vAlertLink() : S.link.kind === 'site' ? vSite() : sheetMode ? vSheet(S.link.job) : vCustomer();
  else if (!S.user) main = vLogin();
  else if (S.doc) main = S.doc.kind === 'invoice' ? vInvoice(S.doc.data) : vStatement(S.doc.data);
  else main = S.user.role === 'control' ? vControl() : S.user.role === 'company' ? vPortal() : vDriver();
  $('#main').innerHTML = main;
  const md = $('#modal');
  md.innerHTML = S.modal ? vModal() : '';
  md.hidden = !S.modal;
  if (S.modal?.kind === 'sign') initPad();
  mountMaps(MAPS);
}
function safeRender() {
  const a = document.activeElement;
  if (S.modal || S.busy || (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName))) return;
  render();
}

const isNight = () => (document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);
function displayControls() {
  const night = isNight();
  return `<div class="disp" role="group" aria-label="Display settings"><button data-a="fs" data-v="-1" aria-label="Smaller text" ${S.scale === SCALES[0] ? 'disabled' : ''}>A−</button><span class="lvl" aria-live="polite">${Math.round(S.scale * 100)}%</span><button data-a="fs" data-v="1" aria-label="Bigger text" ${S.scale === SCALES.at(-1) ? 'disabled' : ''}>A+</button>
  <button data-a="theme" aria-label="${night ? 'Switch to day mode' : 'Switch to night mode'}"><i class="ti ti-${night ? 'sun' : 'moon'}" aria-hidden="true"></i> ${night ? 'Day' : 'Night'}</button></div>`;
}

function vTop() {
  if (sheetMode) return '';
  const right = S.user ? `<div class="who-bar">${displayControls()}<span>${h(S.user.name)}${S.user.companyName ? ' · ' + h(S.user.companyName) : ''}</span><button data-a="pw">Change password</button><button data-a="logout">Log out</button></div>`
    : `<div class="who-bar">${displayControls()}${linkToken ? `<span>${{ alert: 'Job alert', customer: 'Your recovery', site: 'Drop-off confirmation' }[linkKind]}</span>` : ''}</div>`;
  return `<div class="brand"><b>Recovery<span>Hub</span></b>${right}</div>`;
}

function vLogin() {
  return `<div class="login"><div class="card"><h1>Recovery<span style="color:var(--amber)">Hub</span></h1><p class="mut">Log in to the control room, your recovery company portal or the driver app.</p>
  <form class="form" data-f="login"><label>Email or username<input name="u" type="text" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" required></label><label>Password<input name="p" type="password" autocomplete="current-password" required></label><p class="err" id="lerr"></p><button class="btn pri">Log in</button></form></div></div>`;
}

const hostOf = u => { try { return new URL(u).host; } catch { return u; } };

// Payment gateway buttons. Keys can be saved now; automatic links switch on once each provider's API is connected.
function gatewaysCard(title) {
  const gs = S.data.gateways;
  if (!gs) return '';
  return `<div class="card"><div class="ch"><h3>${title}</h3></div><p class="mut sm" style="margin-top:0">Connect a provider to create payment links with the exact amount and confirm payments automatically. Keys can be saved now; automatic links start once the provider’s API connection is switched on. Until then, the saved payment link above is used.</p>
  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px">${gs.map(g => `<div class="sigb"><div class="row"><b style="font-size:1.1rem">${h(g.name)}</b>${g.connected ? `<span class="tag ok">${g.mode === 'live' ? 'Live' : 'Test'}</span>` : '<span class="tag">Not connected</span>'}</div>
    ${g.connected ? `<p class="mut sm" style="margin:6px 0">${g.fields.filter(f => !f.secret).map(f => `${h(f.label)}: ${h(f.saved)}`).join('<br>') || 'Keys saved'}<br>Updated ${dt(g.updatedAt)}</p>` : '<p class="mut sm" style="margin:6px 0">Not connected yet</p>'}
    <div class="acts"><button class="btn sm ${g.connected ? '' : 'pri'}" data-a="gwOpen" data-p="${g.id}">${g.connected ? 'Edit keys' : `Connect ${h(g.name)}`}</button>${g.connected ? `<button class="btn sm danger" data-a="gwOff" data-p="${g.id}">Disconnect</button>` : ''}</div></div>`).join('')}</div></div>`;
}

function gatewayButtons(ctx) {
  const on = S.data.gwAvail || [];
  if (!on.length) return '';
  return `<div class="acts" style="margin:6px 0">${on.map(g => `<button class="btn sm" data-a="gwLink" data-p="${g.id}"><i class="ti ti-link"></i> Create link with ${h(g.name)}</button>`).join('')}</div>`;
}

// Customer payment card for the control room (ctx 'control') or the recovery company (ctx 'company').
function custPayCard(j, ctx) {
  if (j.status === 'cancelled') return '';
  const p = j.payment;
  const due = (j.price || 0) + (j.extras || 0);
  const paid = p?.status === 'paid';
  const iCollect = p && ((ctx === 'control' && p.collector === 'client') || (ctx === 'company' && p.collector === 'company'));
  let body = '';
  if (ctx === 'control' && !paid) {
    body += `<form class="form" data-f="collector" data-v="${j.id}"><div class="g4"><label style="grid-column:span 2">Who collects from the customer?<select name="collector">
      <option value="" ${!p ? 'selected' : ''} disabled>Not decided</option><option value="client" ${p?.collector === 'client' ? 'selected' : ''}>Control room, with your payment link</option>
      <option value="company" ${p?.collector === 'company' ? 'selected' : ''}>${h(j.company?.name || 'Recovery company')}, with their payment link</option><option value="none" ${p?.collector === 'none' ? 'selected' : ''}>No charge to the customer</option></select></label>
      <label>Amount the customer pays (£)<input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" value="${p?.amount ?? (due || '')}"></label><label>&nbsp;<button class="btn" style="width:100%">Save</button></label></div></form>`;
  }
  if (p && p.collector !== 'none') {
    body += paid ? `<div class="note ok">Paid ${money(p.amount)} to ${h(p.payee)} · reference ${h(p.ref)} · recorded by ${h(p.markedBy)} ${dt(p.paidAt)}</div>`
      : `<p class="sm">${money(p.amount || 0)} to be collected by <b>${h(p.payee)}</b>. ${p.sentAt ? `Link sent ${dt(p.sentAt)} (${h(p.linkHost)}).` : 'No link sent yet.'}</p>`;
    if (iCollect && !paid) {
      body += `<form class="form" data-f="paylink" data-v="${j.id}" data-ctx="${ctx}"><div class="g4"><p class="sm" style="grid-column:span 2;margin:auto 0">The customer gets the payment link set up for ${ctx === 'control' ? 'the control room' : 'your company'}, with this amount.</p>
        <label>Amount (£)<input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" value="${p.amount ?? (due || '')}" required></label><label>&nbsp;<button class="btn pri" style="width:100%"><i class="ti ti-send"></i> ${p.sentAt ? 'Resend link' : 'Send payment link'}</button></label></div></form>
        ${gatewayButtons(ctx)}
        <form class="form" data-f="payrecv" data-v="${j.id}" data-ctx="${ctx}" style="margin-top:8px"><div class="g4"><label style="grid-column:span 3">Payment received? Enter the reference from your payment provider<input name="ref" required maxlength="120" placeholder="ch_3PQ…"></label><label>&nbsp;<button class="btn" style="width:100%">Mark as received</button></label></div></form>`;
    }
  } else if (p?.collector === 'none') body += '<p class="mut sm">No charge to the customer on this job.</p>';
  return `<div class="card"><div class="ch"><h3>Customer payment</h3>${paid ? '<span class="tag ok">Paid</span>' : p && p.collector !== 'none' ? '<span class="tag warn">Not paid yet</span>' : ''}</div>
  <p class="mut sm" style="margin-top:0">Payment goes straight to whoever collects. It never passes through RecoveryHub.</p>${body}</div>`;
}

// ---------- control room ----------
function vControl() {
  const st = S.data.stats || {};
  const tiles = [['Active jobs', st.active], ['Awaiting quotes', st.quoting], ['On the road', st.road], ['Delivered', st.delivered]];
  const tabs = [['incidents', 'Incidents'], ['invoices', 'Invoices'], ['reports', 'Reports'], ['companies', 'Recovery companies'], ['messages', 'Messages'], ['users', 'Users'], ['settings', 'Settings'], ...(S.user.isPlatform ? [['platform', 'Platform']] : [])];
  return `<div class="stats">${tiles.map(([l, v]) => `<div class="stat"><span>${l}</span><b>${v || 0}</b></div>`).join('')}</div>
  <div class="subtabs">${tabs.map(([k, l]) => `<button data-a="ctab" data-v="${k}" class="${S.ctab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
  ${({ incidents: cIncidents, invoices: cInvoices, reports: cReports, companies: cCompanies, messages: cMessages, users: cUsers, settings: cSettings, platform: cPlatform })[S.ctab]()}`;
}

function cIncidents() {
  const list = S.data.incidents || [];
  return `<div class="split"><aside class="list"><button class="btn pri" data-a="newinc"><i class="ti ti-plus"></i> New incident</button>
  ${list.length ? list.map(i => `<button class="item ${String(S.sel) === String(i.id) ? 'on' : ''}" data-a="sel" data-v="${i.id}"><div class="row"><b>${h(i.ref)}</b>${pill(i.status)}</div>${i.await_site ? '<span class="tag warn">Awaiting site signature</span>' : ''}
    <div class="mut sm">${h(cap(i.type))} · ${h(i.make || '')} ${h(i.reg)}</div><div class="mut sm">${h(i.pickup_addr)}</div><div class="mut sm">${i.company ? h(i.company) : i.status === 'quoting' ? `${i.quotes} quote${i.quotes === 1 ? '' : 's'}` : ''} · ${dt(i.created_at)}</div></button>`).join('') : '<p class="mut sm">No incidents yet.</p>'}</aside>
  <section>${S.sel === 'new' ? newForm() : S.data.detail && String(S.data.detail.id) === String(S.sel) ? incDetail(S.data.detail) : '<div class="empty">Select an incident, or log a new one.</div>'}</section></div>`;
}

function newForm() {
  const vt = S.cfg.vehicleTypes;
  return `<form class="card form" data-f="newinc"><h2>New incident</h2><div class="g2">
  <label>Type<select name="type"><option value="breakdown">Breakdown</option><option value="accident">Accident</option></select></label>
  <label>Priority<select name="priority"><option value="normal">Normal</option><option value="urgent">Urgent: motorway or live lane</option></select></label>
  <label>Vehicle registration<span style="display:flex;gap:8px;margin-top:4px"><input name="reg" id="nreg" required placeholder="AB12 CDE" style="margin:0;text-transform:uppercase"><button type="button" class="btn" data-a="lookup"><i class="ti ti-search"></i> Look up</button></span></label>
  <label>Make and model<input name="make" id="nmake" placeholder="Ford Focus"></label></div>
  <div id="vres" class="note sm">${S.cfg.vehicleLookup ? 'Enter the registration and tap Look up to fill in the vehicle and its weight.' : 'Vehicle lookup isn’t connected yet. Choose the vehicle type to fill in a typical weight.'}</div>
  <div class="g4"><label style="grid-column:span 2">Vehicle type<select name="body" id="nbody"><option value="">Choose if the lookup finds nothing</option>${vt.map(t => `<option>${h(t[0])}</option>`).join('')}</select></label>
  <label>Gross vehicle weight (kg)<input name="gvwKg" id="ngvw" type="number" min="50" inputmode="numeric" placeholder="1950"></label><label>Kerb weight (kg)<input name="kerbKg" id="nkerb" type="number" min="50" inputmode="numeric" placeholder="1450"></label></div>
  <input type="hidden" name="fuel" id="nfuel"><input type="hidden" name="colour" id="ncol"><input type="hidden" name="vehicleSource" id="nsrc" value="entered by control room">
  <div class="g2"><label>Pickup location<input name="pickup" required placeholder="A3 southbound near Ripley, GU23 6AZ"></label><label>Drop-off location<input name="drop" required placeholder="Woking Bodyshop, GU21 5BX"></label>
  <label>Customer name<input name="custName" required placeholder="Sarah Collins"></label><label>Customer mobile<input name="custPhone" required inputmode="tel" placeholder="07700 900222"></label>
  <label>Drop-off site phone (for sign-off links)<input name="dropPhone" inputmode="tel" placeholder="01483 000000"></label></div>
  <p class="mut sm" style="margin:-4px 0 0">Include a postcode where you can, so the map and distances work.</p>
  <fieldset><legend>Vehicle condition</legend>${['Non-runner', 'Wheels locked', 'Keys available', 'Low clearance', 'Electric vehicle'].map(c => `<label class="ck"><input type="checkbox" name="cond" value="${c}"> ${c}</label>`).join('')}</fieldset>
  <fieldset><legend>Passengers</legend><div class="g4" style="width:100%"><label>Number of people<input type="number" name="pax" min="0" max="8" value="1" inputmode="numeric"></label>
  <label style="grid-column:span 2">Transport needed<select name="paxNeed">${Object.entries(PAXN).map(([k, l]) => `<option value="${k}" ${k === 'with_vehicle' ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>Different address<input name="paxDest" placeholder="Woking station"></label></div>
  <label style="width:100%">Passenger needs<input name="paxNotes" placeholder="Child needs a booster seat, wheelchair user, dog"></label></fieldset>
  <label>Notes for recovery companies<textarea name="notes" rows="2" placeholder="Hazard lights on, on the hard shoulder"></textarea></label>
  <p class="mut sm">When you save, every recovery company gets a WhatsApp or SMS link to quote, and the customer gets a link to share their location and photos.</p>
  <div class="acts"><button class="btn pri">Log incident and send alerts</button><button class="btn" type="button" data-a="sel" data-v="">Discard</button></div></form>`;
}

function incDetail(j) {
  MAPS[`c${j.id}`] = mapSpec(j);
  const live = ['awarded', 'enroute', 'onscene', 'loaded', 'delivered'].includes(j.status);
  const open = !['delivered', 'cancelled'].includes(j.status);
  return `<div class="dhead"><div><h2>${h(j.ref)} · ${h(cap(j.type))}${j.priority === 'urgent' ? ' <span class="tag bad">Urgent</span>' : ''}</h2><div class="mut">${h(j.make || '')} ${h(j.reg)} · logged ${dt(j.createdAt)}</div></div>
  <div class="acts">${pill(j.status)}${j.awaitSite ? '<span class="tag warn">Awaiting site signature</span>' : ''}
  <button class="btn sm" data-a="resendCust" data-v="${j.id}"><i class="ti ti-send"></i> Resend customer link</button>
  ${open ? `<button class="btn sm danger" data-a="cancel" data-v="${j.id}">Cancel job</button>` : ''}
  ${j.status === 'delivered' ? `<a class="btn sm" href="${h(j.links.customer)}?sheet=1" target="_blank" rel="noopener"><i class="ti ti-file-text"></i> Job sheet</a>` : ''}</div></div>
  ${j.status === 'cancelled' ? `<div class="note bad">Cancelled: ${h(j.cancelReason)}</div>` : ''}
  ${facts(j)}
  ${j.status === 'quoting' ? quotesBlock(j) : ''}
  ${live ? trackBlock(j) : `<div class="card"><h3>Map</h3>${mapBox(`c${j.id}`)}${j.pickup.lat == null ? '<p class="mut sm">The pickup isn’t on the map yet. The customer can drop a pin from their link.</p>' : ''}</div>`}
  ${taxiCard(j)}
  ${live ? damageCard(j) + sigBlock(j, `<button class="btn sm" data-a="sign" data-ctx="control" data-s="collect" data-v="${j.id}">Authorise for the customer</button>`, `<button class="btn sm" data-a="resendSite" data-v="${j.id}"><i class="ti ti-send"></i> Resend link to the site</button>`) + notesCard(j, false) : ''}
  ${photosCard(j, true, `control:${j.id}`)}${changesBlock(j, true)}${live ? payBlock(j) + custPayCard(j, 'control') : ''}
  <div class="card"><h3>Links</h3><p class="sm">Customer link: <code>${h(j.links.customer)}</code> <button class="btn sm" data-a="copy" data-v="${h(j.links.customer)}">Copy</button></p>${j.awaitSite ? `<p class="sm">Drop-off site link: <code>${h(j.links.site)}</code> <button class="btn sm" data-a="copy" data-v="${h(j.links.site)}">Copy</button></p>` : ''}</div>
  ${logBlock(j)}`;
}

function quotesBlock(j) {
  const qs = j.quotes;
  const k = S.sort;
  const s = [...qs].sort((a, b) => (k === 'rating' ? (b.rating || 0) - (a.rating || 0) : k === 'price' ? a.price - b.price : k === 'eta' ? a.etaMin - b.etaMin : (a.distMiles ?? 999) - (b.distMiles ?? 999)));
  const mp = Math.min(...qs.map(q => q.price));
  const me = Math.min(...qs.map(q => q.etaMin));
  const w = j.gvwKg || j.kerbKg || 0;
  const left = j.alertsSent - qs.length;
  return `<div class="card"><div class="ch"><h3>Quote comparison</h3><span class="cd"><i class="ti ti-clock"></i> Quotes close in <b>${cdText(j)}</b></span></div>
  <div class="note sm"><i class="ti ti-weight"></i> Vehicle: ${h(vText(j))}</div>${j.paxGo ? `<div class="note sm"><i class="ti ti-users"></i> Passengers: ${h(paxText(j))}</div>` : ''}
  <p class="mut sm" style="margin:0 0 6px">Prices exclude VAT.</p><div class="mini"><span>Alerts sent<b>${j.alertsSent}</b></span><span>Quotes in<b>${qs.length}</b></span><span>Lowest<b>${qs.length ? money(mp) : '–'}</b></span><span>Fastest<b>${qs.length ? me + ' min' : '–'}</b></span></div>
  <div class="sort">Sort by ${[['price', 'Price'], ['eta', 'ETA'], ['dist', 'Distance'], ['rating', 'Rating']].map(([v, l]) => `<button class="chip ${k === v ? 'on' : ''}" data-a="sort" data-v="${v}">${l}</button>`).join('')}</div>
  ${s.length ? `<table class="stack"><thead><tr><th>Recovery company</th><th class="num">Price</th><th class="num">ETA</th><th class="num">Distance</th><th class="num">Takes passengers</th><th class="num">Rating</th><th></th></tr></thead><tbody>${s.map(q => {
    const heavy = w > (q.capacityKg || 0);
    const short = q.seats < j.paxGo;
    return `<tr><td><b>${h(q.company)}</b>${q.price === mp ? ' <span class="tag ok">Cheapest</span>' : ''}${q.etaMin === me ? ' <span class="tag blue">Fastest</span>' : ''}${!q.docsValid ? ' <span class="tag bad">Documents expired</span>' : ''}${heavy ? ` <span class="tag bad">Truck carries up to ${kg(q.capacityKg)}</span>` : ''}${short ? ` <span class="tag warn">${q.seats ? `Takes ${q.seats} of ${j.paxGo}` : 'No passengers'}</span>` : ''}
    <div class="mut sm">${h(q.truck)}${q.note ? ' · ' + h(q.note) : ''}</div></td><td class="num"><b>${money(q.price)}</b></td><td class="num">${q.etaMin} min</td><td class="num">${q.distMiles != null ? q.distMiles + ' mi' : '–'}</td>
    <td class="num">${!j.paxGo ? 'Not needed' : q.seats ? `Yes · ${q.seats}` : 'No'}</td><td class="num">${q.rating ? Number(q.rating).toFixed(1) : 'New'}</td>
    <td>${q.docsValid ? `<button class="btn ${heavy ? '' : 'pri'} sm" data-a="award" data-v="${j.id}" data-q="${q.id}">Award</button>` : '<span class="mut sm">Can’t award</span>'}</td></tr>`;
  }).join('')}</tbody></table>` : '<p class="mut">Waiting for the first quote.</p>'}
  <p class="mut sm">${left > 0 ? `${left} ${left === 1 ? 'company has' : 'companies have'} not quoted yet. ` : ''}Customer details are shared only with the company you award.</p></div>`;
}

function trackBlock(j) {
  return `<div class="card"><div class="ch"><h3>Live tracking</h3>${etaChip(j)}</div><div class="trk">${mapBox(`c${j.id}`)}<div class="who">
  <div><span class="mut sm">Recovery company</span><b>${h(j.company?.name)}</b>${j.company?.phone ? `<div class="sm">${h(j.company.phone)}</div>` : ''}</div><div><span class="mut sm">Agreed price</span><b>${money(j.price)}</b></div>
  <div><span class="mut sm">Driver</span><b>${j.driver ? `${h(j.driver.name)} · ${h(j.driver.phone || '')}` : 'Not assigned yet'}</b></div><div><span class="mut sm">Truck</span><b>${j.truck ? `${h(j.truck.reg)} · ${h(j.truck.type)}` : 'Not assigned yet'}</b></div>
  ${j.truckPos ? `<div class="mut sm">Truck position updated ${tm(j.truckPos.at)}</div>` : ''}</div></div>${steps(j)}</div>`;
}

function payBlock(j) {
  return `<div class="card"><div class="ch"><h3>Payment</h3>${j.paidAt ? `<span class="tag ok">Paid ${dt(j.paidAt)}</span>` : '<span class="tag warn">Unpaid</span>'}</div>
  <div class="mini"><span>Agreed<b>${money(j.price)}</b></span><span>Approved extras<b>${money(j.extras)}</b></span><span>Total<b>${money((j.price || 0) + (j.extras || 0))}</b></span></div>
  <p class="mut sm">Paid by your company outside the app. The recovery company sees this status but can’t change it.</p>
  <div class="acts">${j.paidAt ? '' : `<button class="btn sm" data-a="paid" data-v="${j.id}">Mark as paid</button>`}
  ${j.invoice ? `<button class="btn sm" data-a="viewInv" data-v="${j.invoice.id}"><i class="ti ti-file-invoice"></i> Invoice ${h(j.invoice.number)}</button> <span class="tag ${j.invoice.status === 'paid' ? 'ok' : 'warn'}">${j.invoice.status === 'paid' ? 'Paid' : 'Unpaid'}</span>`
    : j.payment?.collector === 'company' ? '<span class="mut sm">The recovery company collects from the customer, so no self-billed invoice is needed.</span>' : j.status === 'delivered' ? (j.pendingChanges ? '<span class="mut sm">Decide the change requests before invoicing.</span>' : `<button class="btn sm pri" data-a="makeInv" data-v="${j.id}"><i class="ti ti-file-invoice"></i> Create invoice</button>`) : ''}</div></div>`;
}

function taxiCard(j) {
  if (!j.pax || ['cancelled', 'delivered'].includes(j.status) && !j.taxi.length) return '';
  const need = j.paxPicked != null ? Math.max(0, j.paxGo - j.paxPicked) : j.company ? Math.max(0, j.paxGo - (j.paxPromised || 0)) : j.paxGo || j.pax;
  const dest = j.paxNeed === 'other_address' && j.paxDest ? j.paxDest : j.drop.addr;
  const T = S.taxi && S.taxi.id === j.id ? S.taxi : null;
  return `<div class="card"><div class="ch"><h3>Taxi for passengers</h3>${j.taxi.length ? '<span class="tag ok">Booked</span>' : ''}</div>
  ${j.taxi.map(b => `<div class="note ok">${h(b.operator)} · ${h(b.vehicle)} · ${money(b.price)} · ${b.pax} passenger${b.pax == 1 ? '' : 's'} to ${h(b.to)} · ref ${h(b.ref)}${b.simulated ? ' (demo)' : ''}</div>`).join('')}
  <form class="form" data-f="taxiq" data-v="${j.id}"><div class="g4"><label>From<input name="from" value="${h(j.pickup.addr)}" required></label><label>To<input name="to" value="${h(dest)}" required></label><label>Passengers<input name="pax" type="number" min="1" max="8" value="${Math.max(1, need)}" required inputmode="numeric"></label>
  <label>When<select name="when"><option>As soon as possible</option><option>In 30 minutes</option><option>In 1 hour</option></select></label></div><div><button class="btn"><i class="ti ti-car"></i> Get taxi quotes</button></div></form>
  ${T ? `<table class="stack" style="margin-top:10px"><thead><tr><th>Operator</th><th>Vehicle</th><th class="num">Seats</th><th class="num">Pickup in</th><th class="num">Price</th><th></th></tr></thead><tbody>${T.quotes.map((q, n) => `<tr><td><b>${h(q.operator)}</b></td><td>${h(q.vehicle)}</td><td class="num">${q.seats}</td><td class="num">${q.etaMin} min</td><td class="num"><b>${money(q.price)}</b></td><td><button class="btn sm pri" data-a="taxibook" data-v="${j.id}" data-n="${n}">Book</button></td></tr>`).join('')}</tbody></table>
  ${T.simulated ? '<p class="mut sm">Demo quotes. Live quotes appear once the minicabit partner API is connected.</p>' : ''}` : ''}</div>`;
}

function cCompanies() {
  const cs = S.data.companies || [];
  return `<div class="card"><div class="ch"><h3>Recovery companies</h3></div>${cs.length ? `<table class="stack"><thead><tr><th>Company</th><th>Coverage</th><th>Login</th><th>Fleet</th><th class="num">Rating</th><th>Documents</th>${S.user.isPlatform ? '<th>Payment link</th>' : ''}</tr></thead><tbody>
  ${cs.map(c => `<tr><td><b>${h(c.name)}</b><div class="mut sm">${h(c.phone)} · alerts by ${h(c.alertChannel === 'whatsapp' ? 'WhatsApp' : 'SMS')}</div></td><td>${h(c.area || '')}</td><td>${c.loginEmail ? `${h(c.loginEmail)}<div class="mut sm">or ${h(c.login || '')}</div>` : `<code>${h(c.login || '')}</code>`}</td><td>${c.trucks} trucks · ${c.drivers} drivers</td><td class="num">${c.rating ? Number(c.rating).toFixed(1) : 'New'}</td>
  <td><button class="tag tb ${c.docsValid ? 'ok' : 'bad'}" data-a="docs" data-v="${c.id}" data-on="${c.docsValid ? 0 : 1}">${c.docsValid ? 'Valid' : 'Expired'}</button></td>
  ${S.user.isPlatform ? `<td>${c.payLink ? `<span class="sm">${h(hostOf(c.payLink))}</span> <button class="tag tb ${c.payLinkDisabled ? 'bad' : 'ok'}" data-a="plDisable" data-v="${c.id}" data-on="${c.payLinkDisabled ? 0 : 1}">${c.payLinkDisabled ? 'Switched off' : 'On'}</button>` : '<span class="mut sm">Not set</span>'}</td>` : ''}</tr>`).join('')}</tbody></table>` : '<p class="mut">No recovery companies yet. Add the first one below.</p>'}
  <p class="mut sm">Tap a document status to switch it. Companies with expired documents can still quote, but can’t be awarded jobs.</p></div>
  <form class="card form" data-f="addco"><h3>Add a recovery company</h3>${S.creds?.co ? `<div class="note ok">Login created: they log in with <code>${h(S.creds.co.email)}</code> (or username <code>${h(S.creds.co.username)}</code>), temporary password <code>${h(S.creds.co.tempPassword)}</code>. ${S.cfg.messaging ? 'It has also been sent to their mobile.' : 'Messaging isn’t connected yet, so send it to them yourself.'} They’ll set their own password when they log in.</div>` : ''}
  <div class="g2"><label>Company name<input name="name" required placeholder="Hilltop Recovery"></label><label>Coverage area<input name="area" placeholder="Kingston and Epsom"></label>
  <label>Base address or postcode (for distances)<input name="baseAddress" placeholder="KT1 1AA"></label><label>Mobile for job alerts<input name="phone" required inputmode="tel" placeholder="07700 900333"></label>
  <label>Login email<input name="email" type="email" required autocomplete="off" placeholder="office@hilltoprecovery.co.uk"></label>
  <label>Alerts by<select name="alertChannel"><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option></select></label><label>Insurance expiry date<input name="docsExpiry" type="date"></label>
  <label>Business address (for invoices)<textarea name="address" rows="2"></textarea></label><label>VAT number (blank if not VAT registered)<input name="vatNumber" placeholder="GB123456789"></label></div><div><button class="btn pri">Create company and login</button></div></form>`;
}

function cMessages() {
  const ms = S.data.messages || [];
  const st = { sent: 'ok', logged: 'blue', failed: 'bad', no_phone: 'warn' };
  return `<div class="card"><div class="ch"><h3>Messages</h3><span class="mut sm">${S.cfg.messaging ? 'Sent through Twilio' : 'Twilio isn’t connected yet, so messages are logged here only'}</span></div>
  ${ms.length ? ms.map(m => `<div class="msg"><time class="mut">${tm(m.at)}</time><span><span class="tag ${m.channel === 'whatsapp' ? 'ok' : m.channel === 'app' ? 'warn' : 'blue'}">${m.channel === 'app' ? 'Alert' : h(m.channel)}</span> <span class="tag ${st[m.status] || ''}">${h(m.status.replace('_', ' '))}</span></span>
  <div><b>${h(m.to || '')}</b> ${m.phone ? `<span class="mut sm">${h(m.phone)}</span>` : ''} ${m.ref ? `<span class="mut sm">· ${h(m.ref)}</span>` : ''}<div class="sm">${h(m.body)}${m.link ? ` <a href="${h(m.link)}" target="_blank" rel="noopener">${h(m.link)}</a>` : ''}</div>${m.error ? `<div class="sm" style="color:var(--bad)">${h(m.error)}</div>` : ''}</div><span></span></div>`).join('') : '<p class="mut">No messages yet.</p>'}</div>`;
}

function cUsers() {
  const us = S.data.users || [];
  return `<div class="card"><h3>Control room users</h3>${us.map(u => `<div class="li"><i class="ti ti-user"></i><b>${h(u.name)}</b>${u.isPlatform ? ' <span class="tag blue">Platform admin</span>' : ''}<span class="mut">${h(u.email || u.username)}</span></div>`).join('')}</div>
  <form class="card form" data-f="adduser"><h3>Add a control room user</h3>${S.creds?.user ? `<div class="note ok">Login created: <code>${h(S.creds.user.email || S.creds.user.username)}</code>${S.creds.user.email ? ` (or username <code>${h(S.creds.user.username)}</code>)` : ''}, temporary password <code>${h(S.creds.user.tempPassword)}</code>. Give it to them directly.</div>` : ''}
  <div class="g2"><label>Name<input name="name" required></label><label>Email<input name="email" type="email" autocomplete="off"></label><label>Mobile<input name="phone" inputmode="tel"></label></div>${S.user.isPlatform ? '<label class="ck"><input type="checkbox" name="isPlatform" value="1"> Platform admin (DBS): can see and change payment settings</label>' : ''}<div><button class="btn pri">Create login</button></div></form>`;
}


// ---------- invoices, statements, reports, settings ----------
const d8 = t => (t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const invTag = v => (v.status === 'void' ? '<span class="tag bad">Void</span>' : v.status === 'paid' ? '<span class="tag ok">Paid</span>' : v.overdue ? '<span class="tag bad">Overdue</span>' : '<span class="tag warn">Unpaid</span>');
const coOptions = (sel, allLabel) => `<option value="">${allLabel}</option>${(S.data.companies || []).map(c => `<option value="${c.id}" ${String(sel) === String(c.id) ? 'selected' : ''}>${h(c.name)}</option>`).join('')}`;

function invoiceTable(list, showCompany) {
  if (!list.length) return '<p class="mut">No invoices yet.</p>';
  return `<table class="stack"><thead><tr><th>Invoice</th><th>Date</th>${showCompany ? '<th>Recovery company</th>' : ''}<th>Job</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Total</th><th>Status</th><th></th></tr></thead><tbody>
  ${list.map(v => `<tr><td><b>${h(v.number)}</b></td><td>${d8(v.issueDate)}</td>${showCompany ? `<td>${h(v.company)}</td>` : ''}<td>${h(v.ref)}</td><td class="num">${money(v.net)}</td><td class="num">${money(v.vat)}</td><td class="num"><b>${money(v.total)}</b></td><td>${invTag(v)}</td><td><button class="btn sm" data-a="viewInv" data-v="${v.id}">View</button></td></tr>`).join('')}</tbody></table>`;
}

function cInvoices() {
  const d = S.data.invoices;
  if (!d) return '<div class="empty">Loading…</div>';
  const live = d.invoices.filter(v => v.status !== 'void');
  const sum = f => live.filter(f).reduce((a, v) => a + v.total, 0);
  return `<div class="card"><div class="ch"><h3>Self-billed invoices</h3><div class="acts">${d.readyToInvoice ? `<button class="btn pri sm" data-a="bulkInv"><i class="ti ti-files"></i> Invoice ${d.readyToInvoice} delivered job${d.readyToInvoice === 1 ? '' : 's'}</button>` : '<span class="mut sm">Every delivered job is invoiced.</span>'}</div></div>
  <p class="mut sm">Each invoice is issued on the recovery company’s behalf from the agreed price plus approved extras. Invoices can be marked paid or voided, not edited.</p>
  <div class="g4" style="margin:10px 0"><label>Month<input type="month" data-ch="invF" data-k="month" value="${h(S.invF.month)}"></label><label>Recovery company<select data-ch="invF" data-k="companyId">${coOptions(S.invF.companyId, 'All companies')}</select></label>
  <label>Status<select data-ch="invF" data-k="status">${[['', 'All'], ['issued', 'Unpaid'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void']].map(([v, l]) => `<option value="${v}" ${S.invF.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
  <label>Monthly statement<span style="display:flex;gap:6px;margin-top:4px"><input type="month" id="stmtMonth" value="${h(S.stmtMonth)}" style="margin:0"><button class="btn" data-a="statement" ${S.invF.companyId ? '' : 'disabled title="Choose a recovery company first"'}>Open</button></span></label></div>
  <div class="mini"><span>Invoices<b>${live.length}</b></span><span>Total<b>${money(sum(() => true))}</b></span><span>Unpaid<b>${money(sum(v => v.status === 'issued'))}</b></span><span>Overdue<b>${money(sum(v => v.overdue))}</b></span></div>
  ${invoiceTable(d.invoices, true)}</div>`;
}

function pInvoices() {
  const d = S.data.myInvoices;
  if (!d) return '<div class="empty">Loading…</div>';
  return `<div class="card"><div class="ch"><h3>Your invoices</h3><span style="display:flex;gap:6px;align-items:center"><input type="month" id="stmtMonth" value="${h(S.stmtMonth)}" aria-label="Statement month" style="width:auto"><button class="btn sm" data-a="statement">Monthly statement</button></span></div>
  <p class="mut sm">The control room issues these self-billed invoices on your behalf when a job is delivered. Check your address and VAT number under Vehicles and drivers.</p>${invoiceTable(d.invoices, false)}</div>`;
}

function vInvoice(v) {
  const ctl = S.user?.role === 'control';
  const party = (title, x) => `<div><h4>${title}</h4><b>${h(x.name || 'Not set')}</b><div style="white-space:pre-line">${h(x.address || '')}</div>${x.vatNumber ? `<div>VAT number ${h(x.vatNumber)}</div>` : title === 'Supplier' ? '<div>Not VAT registered</div>' : ''}</div>`;
  return `<div class="noprint acts" style="margin-bottom:12px"><button class="btn" data-a="closeDoc"><i class="ti ti-arrow-left"></i> Back</button><button class="btn pri" data-a="print"><i class="ti ti-printer"></i> Print or save as PDF</button>
  ${ctl && v.status === 'issued' ? `<button class="btn" data-a="invPaid" data-v="${v.id}">Mark as paid</button>` : ''}${ctl && v.status !== 'void' ? `<button class="btn danger" data-a="invVoid" data-v="${v.id}">Void invoice</button>` : ''}</div>
  <div class="sheet"><div class="row"><div><h1>Self-billed invoice</h1><div style="font-size:1.2rem"><b>${h(v.number)}</b></div></div><div>${invTag(v)}</div></div>
  ${v.status === 'void' ? `<div class="note bad">Void: ${h(v.voidReason)}</div>` : ''}
  <div class="g2" style="margin:16px 0">${party('Supplier', v.supplier)}${party('Customer', v.customer)}</div>
  <div class="facts">${[['Invoice number', v.number], ['Invoice date', d8(v.issueDate)], ['Tax point', d8(v.issueDate)], ['Due date', d8(v.dueDate)], ['Job reference', v.ref], ['Paid', v.paidAt ? d8(v.paidAt) : 'Not yet']].map(([l, x]) => `<div><span>${l}</span>${h(x)}</div>`).join('')}</div>
  <table><thead><tr><th>Description</th><th class="num">Amount</th></tr></thead><tbody>${v.lines.map(l => `<tr><td>${h(l.desc)}</td><td class="num">${money(l.amount)}</td></tr>`).join('')}</tbody>
  <tfoot><tr><td class="num">Net</td><td class="num">${money(v.net)}</td></tr><tr><td class="num">VAT at ${v.vatRate}%</td><td class="num">${money(v.vat)}</td></tr><tr><td class="num"><b>Total</b></td><td class="num"><b>${money(v.total)}</b></td></tr></tfoot></table>
  <p class="sm" style="margin-top:16px">${h(v.note || '')}</p></div>`;
}

function vStatement(st) {
  return `<div class="noprint acts" style="margin-bottom:12px"><button class="btn" data-a="closeDoc"><i class="ti ti-arrow-left"></i> Back</button><button class="btn pri" data-a="print"><i class="ti ti-printer"></i> Print or save as PDF</button></div>
  <div class="sheet"><h1>Statement · ${new Date(st.from).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h1>
  <div class="g2" style="margin:12px 0"><div><h4>Recovery company</h4><b>${h(st.company.name)}</b><div style="white-space:pre-line">${h(st.company.address || '')}</div>${st.company.vatNumber ? `<div>VAT number ${h(st.company.vatNumber)}</div>` : ''}</div><div><h4>Customer</h4><b>${h(st.customer.name)}</b><div style="white-space:pre-line">${h(st.customer.address || '')}</div></div></div>
  ${st.invoices.length ? `<table><thead><tr><th>Invoice</th><th>Date</th><th>Job</th><th class="num">Net</th><th class="num">VAT</th><th class="num">Total</th><th>Status</th></tr></thead><tbody>
  ${st.invoices.map(v => `<tr><td>${h(v.number)}</td><td>${d8(v.issueDate)}</td><td>${h(v.ref)}</td><td class="num">${money(v.net)}</td><td class="num">${money(v.vat)}</td><td class="num">${v.status === 'void' ? '<s>' + money(v.total) + '</s>' : money(v.total)}</td><td>${v.status === 'void' ? 'Void' : v.status === 'paid' ? 'Paid' : 'Unpaid'}</td></tr>`).join('')}</tbody>
  <tfoot><tr><td colspan="3" class="num"><b>Totals</b></td><td class="num">${money(st.totals.net)}</td><td class="num">${money(st.totals.vat)}</td><td class="num"><b>${money(st.totals.total)}</b></td><td></td></tr></tfoot></table>
  <div class="mini" style="margin-top:12px"><span>Paid<b>${money(st.totals.paid)}</b></span><span>Unpaid<b>${money(st.totals.unpaid)}</b></span></div>` : '<p class="mut">No invoices this month.</p>'}</div>`;
}

function repRange() {
  const f = S.repF;
  const n = new Date();
  if (f.preset === 'month') return { from: new Date(n.getFullYear(), n.getMonth(), 1).getTime(), to: new Date(n.getFullYear(), n.getMonth() + 1, 1).getTime() };
  if (f.preset === 'last') return { from: new Date(n.getFullYear(), n.getMonth() - 1, 1).getTime(), to: new Date(n.getFullYear(), n.getMonth(), 1).getTime() };
  if (f.preset === 'year') return { from: new Date(n.getFullYear(), 0, 1).getTime(), to: new Date(n.getFullYear() + 1, 0, 1).getTime() };
  if (f.preset === 'custom') return { from: f.from ? new Date(f.from + 'T00:00').getTime() : '', to: f.to ? new Date(f.to + 'T00:00').getTime() + 86400000 : '' };
  return { from: '', to: '' };
}
function repQuery() {
  const r = repRange();
  const q = new URLSearchParams();
  if (r.from) q.set('from', r.from);
  if (r.to) q.set('to', r.to);
  if (S.repF.companyId) q.set('companyId', S.repF.companyId);
  if (S.repF.status) q.set('status', S.repF.status);
  return q;
}

function cReports() {
  const d = S.data.report;
  const f = S.repF;
  const presets = [['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['all', 'All time'], ['custom', 'Custom dates']];
  const groupTable = (title, col, rows) => `<div class="card"><h3>${title}</h3>${rows.length ? `<table class="stack"><thead><tr><th>${col}</th><th class="num">Jobs</th><th class="num">Delivered</th><th class="num">Cancelled</th><th class="num">Spend</th><th class="num">Extras</th><th class="num">Unpaid</th></tr></thead><tbody>
    ${rows.map(g => `<tr><td><b>${h(g.name)}</b></td><td class="num">${g.jobs}</td><td class="num">${g.delivered}</td><td class="num">${g.cancelled}</td><td class="num">${money(g.spend)}</td><td class="num">${money(g.extras)}</td><td class="num">${money(g.unpaid)}</td></tr>`).join('')}</tbody></table>` : '<p class="mut">No jobs in this period.</p>'}</div>`;
  const top = `<div class="card"><h3>Jobs and spend</h3><div class="sort">${presets.map(([v, l]) => `<button class="chip ${f.preset === v ? 'on' : ''}" data-a="repPreset" data-v="${v}">${l}</button>`).join('')}</div>
  <div class="g4">${f.preset === 'custom' ? `<label>From<input type="date" data-ch="repF" data-k="from" value="${h(f.from)}"></label><label>To<input type="date" data-ch="repF" data-k="to" value="${h(f.to)}"></label>` : ''}
  <label>Recovery company<select data-ch="repF" data-k="companyId">${coOptions(f.companyId, 'All companies')}</select></label>
  <label>Status<select data-ch="repF" data-k="status">${[['', 'All'], ...Object.entries(LB).filter(([k]) => k !== 'taken')].map(([v, l]) => `<option value="${v}" ${f.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
  <p class="mut sm">Jobs are counted by the date they were logged. Spend is what you owe recovery companies: the agreed price plus approved extras on delivered jobs, excluding VAT, and not counting jobs where the recovery company was paid by the customer.</p></div>`;
  if (!d) return top + '<div class="empty">Loading…</div>';
  const m = d.summary;
  const tiles = [['Jobs logged', m.jobs], ['Delivered', m.delivered], ['Cancelled', m.cancelled], ['Still open', m.open], ['Spend', money(m.spend)], ['Approved extras', money(m.extras)], ['Average delivered job', money(m.averageJob)], ['Paid', money(m.paid)], ['Unpaid', money(m.unpaid)], ['VAT on invoices', money(m.vatInvoiced)], ['Delivered, not invoiced', m.notInvoiced], ['Customers paid control room', money(m.customerCollectedByClient)], ['Customers paid recovery companies', money(m.customerCollectedByCompanies)], ['Customer payments outstanding', money(m.customerOutstanding)]];
  return `${top}<div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">${tiles.map(([l, v]) => `<div class="stat"><span>${l}</span><b>${v}</b></div>`).join('')}</div>
  ${groupTable('By recovery company', 'Recovery company', d.byCompany)}${groupTable('By month', 'Month', d.byMonth.map(g => ({ ...g, name: g.name === 'Not awarded' ? g.name : new Date(g.name + '-01T12:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) })))}${groupTable('By type', 'Type', d.byType)}
  <div class="card"><div class="ch"><h3>Jobs (${d.jobs.length})</h3><button class="btn sm" data-a="csv"><i class="ti ti-download"></i> Download CSV</button></div>
  ${d.jobs.length ? `<div style="overflow-x:auto"><table><thead><tr><th>Job</th><th>Logged</th><th>Type</th><th>Status</th><th>Vehicle</th><th>Recovery company</th><th class="num">Price</th><th class="num">Extras</th><th class="num">Total</th><th>Invoice</th><th>Paid</th><th>Customer payment</th></tr></thead><tbody>
  ${d.jobs.slice(0, 200).map(j => `<tr><td><b>${h(j.ref)}</b></td><td>${d8(j.createdAt)}</td><td>${h(cap(j.type))}</td><td>${pill(j.status)}</td><td>${h([j.make, j.reg].filter(Boolean).join(' '))}</td><td>${h(j.company || '–')}</td><td class="num">${j.price != null ? money(j.price) : '–'}</td><td class="num">${j.extras ? money(j.extras) : '–'}</td><td class="num">${j.total != null ? money(j.total) : '–'}</td><td>${h(j.invoice || '–')}</td><td>${j.status === 'delivered' ? (j.paid ? 'Yes' : 'No') : '–'}</td><td>${!j.collector ? '–' : j.collector === 'none' ? 'No charge' : `${money(j.customerAmount)} to ${j.collector === 'client' ? 'control room' : 'recovery company'} · ${j.customerPaid ? 'paid' : 'unpaid'}`}</td></tr>`).join('')}</tbody></table></div>
  ${d.jobs.length > 200 ? `<p class="mut sm">Showing the latest 200. The CSV has all ${d.jobs.length}.</p>` : ''}` : '<p class="mut">No jobs in this period.</p>'}</div>`;
}

function cPlatform() {
  const d = S.data.plat;
  if (!d) return '<div class="empty">Loading…</div>';
  const isClient = S.platOwner === 'client';
  const co = isClient ? null : d.companies.find(c => `company:${c.id}` === S.platOwner);
  const current = isClient ? d.clientPayLink : co?.payLink || '';
  return `<div class="card"><div class="ch"><h3>Platform: payment settings</h3><span class="tag blue">Only platform admins see this</span></div>
  <p class="mut sm" style="margin-top:0">Set the payment link and payment gateway for the control room and for each recovery company. They can use these on jobs, but can’t see or change them.</p>
  <label style="max-width:420px">Account<select data-ch="platOwner"><option value="client" ${isClient ? 'selected' : ''}>${h(d.clientName)} (control room)</option>${d.companies.map(c => `<option value="company:${c.id}" ${S.platOwner === `company:${c.id}` ? 'selected' : ''}>${h(c.name)}</option>`).join('')}</select></label></div>
  <form class="card form" data-f="platLink"><h3>Payment link for ${h(isClient ? d.clientName : co?.name || '')}</h3><p class="mut sm" style="margin-top:0">Sent to customers when ${isClient ? 'the control room collects' : 'this company collects'} payment. Any secure https link: Stripe, SumUp, Square, DPayments and so on.</p>
  <div class="g4"><label style="grid-column:span 3">Payment link<input name="link" type="url" value="${h(current)}" placeholder="https://…"></label><label>&nbsp;<button class="btn pri" style="width:100%">Save link</button></label></div>
  ${co?.payLink ? `<div class="acts"><span class="sm">Link is <b>${co.payLinkDisabled ? 'switched off' : 'on'}</b> for this company.</span><button type="button" class="btn sm" data-a="plDisable" data-v="${co.id}" data-on="${co.payLinkDisabled ? 0 : 1}">${co.payLinkDisabled ? 'Switch on' : 'Switch off'}</button></div>` : ''}</form>
  ${gatewaysCard(`Payment gateways for ${h(isClient ? d.clientName : co?.name || '')}`)}`;
}

function cSettings() {
  const st = S.data.settings;
  if (!st) return '<div class="empty">Loading…</div>';
  return `<form class="card form" data-f="settings"><h3>Billing details</h3><p class="mut sm">Your client’s details appear as the customer on every self-billed invoice. Changes apply to new invoices only.</p>
  <div class="g2"><label>Company name<input name="billName" required value="${h(st.billName)}" placeholder="Acme Assist Ltd"></label><label>VAT number<input name="billVat" value="${h(st.billVat)}" placeholder="GB123456789"></label>
  <label>Billing address<textarea name="billAddress" rows="3" required>${h(st.billAddress)}</textarea></label>
  <div class="g2"><label>Payment terms (days)<input name="paymentTermsDays" type="number" min="0" max="365" required value="${h(st.paymentTermsDays)}"></label><label>VAT rate (%)<input name="vatRate" type="number" min="0" max="100" step="0.5" required value="${h(st.vatRate)}"></label></div></div>
  <label>Self-billing wording on invoices<textarea name="invoiceNote" rows="3">${h(st.invoiceNote)}</textarea></label>
  <p class="mut sm">Self-billing needs a written agreement with each recovery company, and HMRC has rules on what the invoice must say. Check the wording with your accountant.</p><div><button class="btn pri">Save billing details</button></div></form>`;
}

// ---------- recovery company portal ----------
function vPortal() {
  const tabs = [['alerts', 'Job alerts'], ['jobs', 'My jobs'], ['invoices', 'Invoices'], ['fleet', 'Vehicles and drivers']];
  const docs = S.data.alerts?.company?.docsValid;
  return `<div class="phead"><h2 style="margin:0">${h(S.user.companyName)}</h2><div class="subtabs" style="margin:0">${tabs.map(([k, l]) => `<button data-a="ptab" data-v="${k}" class="${S.ptab === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
  ${docs === false ? '<div class="note bad">Your insurance document has expired. You can still quote, but you can’t be awarded jobs until it’s renewed.</div>' : ''}
  ${S.ptab === 'alerts' ? pAlerts() : S.ptab === 'jobs' ? pJobs() : S.ptab === 'invoices' ? pInvoices() : pFleet()}`;
}

function quoteForm(j, trucks, via) {
  const w = j.gvwKg || j.kerbKg || 0;
  return `<form class="form" data-f="quote" data-v="${j.id}" data-via="${via}"><h3>Send your quote</h3><div class="g4">
  <label>Price (£, excluding VAT)<input name="price" type="number" min="1" step="0.01" required inputmode="decimal" placeholder="185"></label><label>ETA (minutes)<input name="etaMin" type="number" min="1" required inputmode="numeric" placeholder="25"></label>
  <label style="grid-column:span 2">Truck<select name="truckId" required>${trucks.map(t => `<option value="${t.id}">${h(t.reg)} · ${h(t.type)}${w > t.capacity_kg ? ' (over capacity for this vehicle)' : ''}</option>`).join('')}</select></label></div>
  ${j.paxGo ? `<fieldset><legend>Passengers: ${j.paxGo} ${j.paxGo == 1 ? 'person needs' : 'people need'} transport (${h(paxText(j))})</legend><label class="ck"><input type="radio" name="paxYes" value="yes" required> Yes, we’ll take passengers to the drop-off</label><label class="ck"><input type="radio" name="paxYes" value="no"> No, they’ll need a taxi</label>
  <label class="ck">How many? <input type="number" name="paxN" min="1" max="${j.paxGo}" value="${Math.min(j.paxGo, trucks[0]?.seats || 1)}" inputmode="numeric" style="width:80px"></label></fieldset>` : ''}
  <label>Note<input name="note" maxlength="255" placeholder="Booster seat on board"></label>${trucks.length ? '<div><button class="btn pri">Send quote</button></div>' : '<div class="note warn">Add a vehicle under Vehicles and drivers before quoting.</div>'}</form>`;
}

function alertCard(j, trucks, via) {
  MAPS[`a${j.id}`] = mapSpec(j);
  const q = j.myQuote;
  return `<div class="card"><div class="dhead"><div><h2>${h(j.ref)} · ${h(cap(j.type))}${j.priority === 'urgent' ? ' <span class="tag bad">Urgent</span>' : ''}</h2><div class="mut">${h(j.make || '')} ${h(j.reg)}</div></div><span class="cd"><i class="ti ti-clock"></i> Quotes close in <b>${cdText(j)}</b></span></div>
  ${facts(j)}${mapBox(`a${j.id}`, 'sm')}${photosCard(j, false)}
  ${q ? `<div class="note ok">Your quote: <b>${money(q.price)}</b>, ETA ${q.etaMin} min, ${h(q.truck)}${q.paxAsked ? `, ${q.seats ? `taking ${q.seats} passenger${q.seats == 1 ? '' : 's'}` : 'not taking passengers'}` : ''}. A sent quote can’t be changed. <button class="btn sm" data-a="withdraw" data-v="${j.id}" data-via="${via}">Withdraw quote</button></div>` : quoteForm(j, trucks, via)}</div>`;
}

function pAlerts() {
  const d = S.data.alerts;
  if (!d) return '<div class="empty">Loading…</div>';
  return (d.alerts.length ? d.alerts.map(j => alertCard(j, d.trucks, 'portal')).join('') : '<div class="empty">No open job alerts. New ones arrive by WhatsApp or SMS with a link straight to the job.</div>')
    + (d.taken.length ? `<div class="card"><h3>Taken by another company</h3>${d.taken.map(t => `<div class="mut sm">${h(t.ref)} · ${h(t.pickup_addr)}</div>`).join('')}</div>` : '');
}

function pJobs() {
  const d = S.data.jobs;
  if (!d) return '<div class="empty">Loading…</div>';
  if (!d.jobs.length) return '<div class="empty">No jobs awarded to you yet.</div>';
  return d.jobs.map(j => {
    const open = !['delivered', 'cancelled'].includes(j.status);
    MAPS[`p${j.id}`] = mapSpec(j);
    return `<div class="card"><div class="dhead"><div><h2>${h(j.ref)} · ${h(cap(j.type))}</h2><div class="mut">${h(j.make || '')} ${h(j.reg)} · agreed ${money(j.price)}</div></div><div class="acts">${pill(j.status)}${j.awaitSite ? '<span class="tag warn">Awaiting site signature</span>' : ''}${j.paidAt ? '<span class="tag ok">Paid</span>' : j.status !== 'cancelled' ? '<span class="tag warn">Unpaid</span>' : ''}</div></div>
    ${open ? '<div class="note"><i class="ti ti-lock"></i> Job details are locked by the control room. Use Request change if something is different on the day.</div>' : ''}${facts(j)}
    ${['awarded', 'enroute'].includes(j.status) ? `<div class="g2" style="margin-bottom:12px"><label>Driver<select data-ch="assignDriver" data-v="${j.id}"><option value="">Choose a driver</option>${d.drivers.map(x => `<option value="${x.id}" ${j.driver?.id === x.id ? 'selected' : ''}>${h(x.name)}</option>`).join('')}</select></label>
    <label>Truck<select data-ch="assignTruck" data-v="${j.id}">${d.trucks.map(t => `<option value="${t.id}" ${j.truck?.id === t.id ? 'selected' : ''}>${h(t.reg)} · ${h(t.type)}</option>`).join('')}</select></label></div>` : ''}
    ${j.paxGo ? `<p class="sm"><i class="ti ti-users"></i> You agreed to take ${j.paxPromised || 0} of ${j.paxGo} passengers.</p>` : ''}
    ${open ? `<div class="ch"><span></span>${etaChip(j)}</div>${mapBox(`p${j.id}`, 'sm')}` : ''}
    ${damageCard(j)}${['onscene', 'loaded', 'delivered'].includes(j.status) ? notesCard(j, open || j.awaitSite) : ''}${photosCard(j, open, `company:${j.id}`)}
    ${sigBlock(j, '', `<button class="btn sm" data-a="resendSite" data-v="${j.id}"><i class="ti ti-send"></i> Resend link to the site</button>`)}${j.payment?.collector === 'company' ? custPayCard(j, 'company') : ''}${changesBlock(j, false)}
    ${j.status !== 'cancelled' ? `<div class="acts"><button class="btn" data-a="reqchg" data-v="${j.id}"><i class="ti ti-edit"></i> Request change</button>${['awarded', 'enroute'].includes(j.status) ? `<button class="btn danger" data-a="handback" data-v="${j.id}">We can’t do this job</button>` : ''}</div>` : ''}</div>`;
  }).join('');
}

function pFleet() {
  const d = S.data.fleet;
  if (!d) return '<div class="empty">Loading…</div>';
  return `<div class="g2" style="align-items:start"><div class="card"><h3>Vehicles</h3>${d.trucks.map(t => `<div class="li"><i class="ti ti-truck"></i><b>${h(t.reg)}</b><span class="mut">${h(t.type)} · ${t.seats} seat${t.seats == 1 ? '' : 's'} · carries up to ${kg(t.capacity_kg)}</span></div>`).join('') || '<p class="mut sm">No vehicles yet.</p>'}
  <form class="form" data-f="addtruck" style="margin-top:12px"><div class="g2"><label>Registration<input name="reg" required placeholder="AB12 CDE"></label><label>Type<select name="type"><option>Flatbed 3.5t</option><option>Flatbed 7.5t</option><option>Flatbed 12t</option><option>Spectacle lift</option><option>HGV recovery</option></select></label>
  <label>Passenger seats<select name="seats">${[0, 1, 2, 3, 4].map(n => `<option ${n === 2 ? 'selected' : ''}>${n}</option>`).join('')}</select></label><label>Maximum load (kg, optional)<input name="capacityKg" type="number" min="100" inputmode="numeric" placeholder="Typical for the type"></label></div><div><button class="btn">Add vehicle</button></div></form></div>
  <div class="card"><h3>Drivers</h3>${d.drivers.map(x => `<div class="li"><i class="ti ti-user"></i><b>${h(x.name)}</b><span class="mut">${h(x.phone || '')} · ${h(x.email || x.username)}</span></div>`).join('') || '<p class="mut sm">No drivers yet.</p>'}
  ${S.creds?.driver ? `<div class="note ok">Driver login: <code>${h(S.creds.driver.email || S.creds.driver.username)}</code>${S.creds.driver.email ? ` (or <code>${h(S.creds.driver.username)}</code>)` : ''}, temporary password <code>${h(S.creds.driver.tempPassword)}</code>. ${S.cfg.messaging ? 'Also sent to their phone.' : 'Messaging isn’t connected yet, so give it to them yourself.'}</div>` : ''}
  <form class="form" data-f="adddriver" style="margin-top:12px"><div class="g2"><label>Name<input name="name" required placeholder="Jo Turner"></label><label>Mobile<input name="phone" required inputmode="tel" placeholder="07700 900444"></label><label style="grid-column:1/-1">Email (optional, for logging in)<input name="email" type="email" autocomplete="off" placeholder="jo@hilltoprecovery.co.uk"></label></div><div><button class="btn">Add driver</button></div></form>
  <p class="mut sm">Each driver gets their own login and sees only the jobs assigned to them.</p></div></div>
  <form class="card form" data-f="codetails"><h3>Company details for invoices</h3><p class="mut sm">These appear on the self-billed invoices the control room issues to you. VAT is added only if you give a VAT number.</p>
  <div class="g2"><label>Business address<textarea name="address" rows="2">${h(S.data.me?.address || '')}</textarea></label><label>VAT number (leave blank if not VAT registered)<input name="vatNumber" value="${h(S.data.me?.vatNumber || '')}" placeholder="GB123456789"></label></div><div><button class="btn">Save details</button></div></form>`;
}

// ---------- driver app ----------
let watchId = null;
let lastSent = 0;
function syncGps() {
  const j = S.data.job;
  const need = j && ['enroute', 'loaded'].includes(j.status) && navigator.geolocation;
  if (need && watchId == null) {
    watchId = navigator.geolocation.watchPosition(p => {
      S.gps = { lat: p.coords.latitude, lng: p.coords.longitude };
      S.gpsErr = false;
      if (Date.now() - lastSent > 15000) { lastSent = Date.now(); api('POST', '/api/driver/location', S.gps).catch(() => {}); }
    }, () => { S.gpsErr = true; }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  } else if (!need && watchId != null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
}

function vDriver() {
  const j = S.data.job;
  if (!j) return '<div class="phonewrap"><div class="empty">No active job. When your company assigns you one, it appears here.</div></div>';
  MAPS[`d${j.id}`] = mapSpec(j);
  const s = j.signatures?.collect;
  let a = '';
  if (j.status === 'awarded') a = `<button class="btn pri wide" data-a="st" data-v="${j.id}" data-s="enroute"><i class="ti ti-navigation"></i> Start journey</button><p class="mut sm">Your location is shared with the control room and the customer while you drive to the job and to the drop-off.</p>`;
  if (j.status === 'enroute') a = `<button class="btn pri wide" data-a="st" data-v="${j.id}" data-s="onscene"><i class="ti ti-map-pin"></i> Arrived on scene</button>`;
  if (j.status === 'onscene') {
    a = `<div class="card"><div class="ch"><h3>1. Damage sheet</h3>${j.damage ? '<span class="tag ok">Done</span>' : '<span class="tag warn">Required</span>'}</div>${j.damage ? damageView(j) : '<p class="sm">Mark every scratch, dent or crack on the diagram. At night or in rain, tick Photos not possible and the sheet stands on its own.</p>'}
    ${s ? '' : `<button class="btn ${j.damage ? '' : 'pri'} wide" data-a="dmg"><i class="ti ti-clipboard-list"></i> ${j.damage ? 'Edit damage sheet' : 'Fill in damage sheet'}</button>`}</div>
    ${j.paxGo ? `<div class="card"><div class="ch"><h3>Passengers</h3>${j.paxPicked != null ? '<span class="tag ok">Confirmed</span>' : '<span class="tag warn">Required</span>'}</div><p class="sm">${h(paxText(j))}</p>
    ${j.paxPicked != null ? `<p class="sm"><b>${j.paxPicked}</b> picked up</p>` : `<form class="form" data-f="pax" data-v="${j.id}"><label>How many are travelling with you?<input name="n" type="number" min="0" max="8" required inputmode="numeric" value="${j.paxPromised || 0}"></label><p class="mut sm">Your company agreed to take ${j.paxPromised || 0}. Any others go by taxi, arranged by the control room.</p><button class="btn">Confirm passengers</button></form>`}</div>` : ''}
    ${photosCard(j, true, `driver:${j.id}`)}
    <div class="card"><h3>2. Collection signature</h3>${s ? (s.signed ? `<div class="note ok">Signed by ${h(s.name)} at ${tm(s.at)}</div>` : `<div class="note warn">Flagged: ${h(s.flagged)}. The customer has a link to sign remotely.</div>`)
      : j.damage ? `<button class="btn pri wide" data-a="sign" data-ctx="driver" data-s="collect" data-v="${j.id}"><i class="ti ti-signature"></i> Customer signs here</button><button class="btn wide" data-a="flag" data-s="collect" data-v="${j.id}">Customer can’t sign</button>` : '<div class="note"><i class="ti ti-lock"></i> Complete the damage sheet first. The customer signs to agree it.</div>'}</div>
    <button class="btn wide ${s ? 'pri' : ''}" data-a="st" data-v="${j.id}" data-s="loaded">${s ? '<i class="ti ti-truck"></i>' : '<i class="ti ti-lock"></i>'} Load and depart</button>`;
  }
  if (j.status === 'loaded') {
    a = j.atDrop ? `${notesCard(j, true)}<div class="card"><h3>Drop-off signature</h3>${j.deliveryNotes?.length ? `<button class="btn pri wide" data-a="sign" data-ctx="driver" data-s="deliver" data-v="${j.id}"><i class="ti ti-signature"></i> Garage or storage signs here</button><button class="btn wide" data-a="flag" data-s="deliver" data-v="${j.id}">No one on site to sign</button>` : '<div class="note"><i class="ti ti-lock"></i> Add a delivery note first, such as where the vehicle is parked and where the keys are.</div>'}</div>`
      : `${j.paxNeed === 'other_address' && j.paxPicked ? `<div class="note warn sm"><i class="ti ti-users"></i> Drop passengers at ${h(j.paxDest || 'their address')} on the way.</div>` : ''}<button class="btn pri wide" data-a="st" data-v="${j.id}" data-s="atdrop"><i class="ti ti-flag"></i> Arrived at drop-off</button>`;
  }
  return `<div class="phonewrap pbody"><div class="row"><h2 style="margin:0">${h(j.ref)}</h2>${pill(j.status)}</div><div class="mut sm">${h(j.make || '')} ${h(j.reg)} · ${h(j.customer?.name)} <a href="tel:${h(j.customer?.phone)}">${h(j.customer?.phone)}</a></div>
  ${mapBox(`d${j.id}`, 'sm')}${['enroute', 'loaded'].includes(j.status) ? etaChip(j) : ''}${S.gpsErr && ['enroute', 'loaded'].includes(j.status) ? '<div class="note warn sm">Location is off. Turn on location for this site so the customer can see you coming.</div>' : ''}
  <p class="sm"><b>Pickup</b> ${h(j.pickup.addr)} ${j.pickup.lat != null ? `<a href="https://www.google.com/maps/dir/?api=1&destination=${j.pickup.lat},${j.pickup.lng}" target="_blank" rel="noopener">Navigate</a>` : ''}<br><b>Drop-off</b> ${h(j.drop.addr)} ${j.drop.lat != null ? `<a href="https://www.google.com/maps/dir/?api=1&destination=${j.drop.lat},${j.drop.lng}" target="_blank" rel="noopener">Navigate</a>` : ''}<br>
  <b>Vehicle</b> ${h(vText(j))}<br><b>Condition</b> ${h((j.cond || []).join(', ') || 'Not specified')}<br><b>Passengers</b> ${h(paxText(j))}${j.custLocationNote ? `<br><b>Customer location note</b> ${h(j.custLocationNote)}` : ''}${j.custNotes ? `<br><b>From the customer</b> ${h(j.custNotes)}` : ''}</p>${a}</div>`;
}

// ---------- links ----------
function vAlertLink() {
  const L = S.link;
  if (L.job.status === 'taken') return `<div class="phonewrap"><div class="empty">${h(L.job.ref)} has been given to another company. Thanks for quoting.</div></div>`;
  if (L.job.status !== 'quoting' && !L.job.myQuote) return `<div class="phonewrap"><div class="empty">${h(L.job.ref)} is no longer open for quotes.</div></div>`;
  return `<div class="phonewrap"><p class="mut sm">Quoting as ${h(L.company.name)}. <a href="/">Log in to your portal</a> to manage jobs, vehicles and drivers.</p>${L.company.docsValid ? '' : '<div class="note bad">Your insurance document has expired. You can quote, but can’t be awarded jobs until it’s renewed.</div>'}${alertCard(L.job, L.trucks, 'link')}</div>`;
}

function vCustomer() {
  const j = S.link.job;
  MAPS.cust = mapSpec(j, ['quoting', 'awarded'].includes(j.status) ? (lat, lng) => setPin(lat, lng) : null);
  let body;
  if (j.status === 'cancelled') body = '<h2>This recovery was cancelled</h2><p class="mut">Call the control room if you still need help.</p>';
  else if (j.status === 'delivered') {
    const d = j.signatures?.deliver;
    body = `<h2>Your vehicle has been delivered</h2><p>Delivered to ${h(j.drop.addr)} at ${tm(d?.at)}${d?.signed ? `, signed for by ${h(d.name)}` : '. The site will confirm receipt when it opens'}.</p><a class="btn" href="?sheet=1"><i class="ti ti-file-text"></i> View job sheet</a>`;
  } else if (['quoting', 'awarded'].includes(j.status)) {
    body = `<h2>We’re arranging your recovery</h2><p class="mut sm">Ref ${h(j.ref)} · ${h(j.make || '')} ${h(j.reg)}</p>${mapBox('cust', 'sm')}<p class="mut sm">Tap the map to put the pin exactly where your vehicle is.</p>
    <button class="btn pri wide" data-a="geo"><i class="ti ti-current-location"></i> Share my location</button>${S.geoMsg ? `<div class="note warn sm">${h(S.geoMsg)}</div>` : ''}
    <form class="form" data-f="cust" style="margin:12px 0"><label>Or describe where you are (what3words, junction, landmark)<input name="locationNote" value="${h(j.custLocationNote || '')}" placeholder="///filled.count.soap"></label>
    ${j.status === 'quoting' ? `<label>How many people are with the vehicle?<input name="pax" type="number" min="0" max="8" inputmode="numeric" value="${j.pax}"></label><label>Do they need a lift?<select name="paxNeed">${Object.entries(PAXN).map(([k, l]) => `<option value="${k}" ${k === j.paxNeed ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>Different address (if needed)<input name="paxDest" value="${h(j.paxDest || '')}"></label>` : ''}
    <label>Anything we should know?<textarea name="notes" rows="2" placeholder="Keys in the car, child needs a booster seat">${h(j.custNotes || '')}</textarea></label><button class="btn">Save details</button></form>
    ${photosCard(j, true, 'link')}<div class="note warn sm"><i class="ti ti-alert-triangle"></i> On a motorway? Get behind the barrier, away from the vehicle and traffic. In danger, call 999.</div>`;
  } else {
    const s = j.signatures?.collect;
    body = `<h2>${j.status === 'loaded' ? 'Your vehicle is on its way' : 'Help is on the way'}</h2><p class="mut sm">${h(j.company?.name)}${j.truck ? ' · truck ' + h(j.truck.reg) : ''}</p>${mapBox('cust', 'sm')}
    ${['enroute', 'loaded'].includes(j.status) ? `<div class="big"><b>${h(etaText(j))}</b></div><p class="mut sm">${j.status === 'enroute' ? 'Until the truck reaches you' : 'Until delivery to ' + h(j.drop.addr)}</p>` : '<div class="big"><b>The driver is with you</b></div>'}
    ${j.driver ? `<div class="drv"><span class="av">${h(j.driver.name.split(' ').map(x => x[0]).join(''))}</span><div><b>${h(j.driver.name)}</b>${j.company?.phone ? `<div class="mut sm">Company: <a href="tel:${h(j.company.phone)}">${h(j.company.phone)}</a></div>` : ''}</div></div>` : ''}
    ${s?.flagged && !s.signed ? `<div class="card" style="margin-top:12px"><h3>Please authorise your recovery</h3><p class="sm">The driver couldn’t get your signature at the roadside. Check the damage sheet, then sign.</p>${damageView(j)}
      ${S.otp ? `<form class="form" data-f="otp"><label>Enter the 6-digit code we texted you${S.otp.devCode ? ` (test code ${h(S.otp.devCode)})` : ''}<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label><button class="btn pri">Verify and sign</button></form>` : '<button class="btn pri wide" data-a="otp">Text me a code</button>'}</div>` : ''}${steps(j, true)}`;
  }
  const p = j.payment;
  const pay = j.status !== 'cancelled' && p && p.collector !== 'none' && (p.status === 'paid' ? `<div class="note ok">Payment of ${money(p.amount)} to ${h(p.payee)} received. Thank you.</div>`
    : p.link ? `<div class="card"><h3>Payment due: ${money(p.amount)}</h3><p class="sm">Payable to <b>${h(p.payee)}</b> for your vehicle recovery. You’ll pay on their secure payment page at <b>${h(p.linkHost)}</b>.</p>
      <a class="btn pri wide" href="${h(p.link)}" target="_blank" rel="noopener noreferrer"><i class="ti ti-credit-card"></i> Pay ${money(p.amount)} now</a><p class="mut sm">Only pay on a page at ${h(p.linkHost)}. If anything looks wrong, call the recovery company before paying.</p></div>` : '');
  return `<div class="phonewrap pbody">${pay || ''}${body}</div>`;
}

function vSite() {
  const j = S.link.job;
  return `<div class="phonewrap pbody"><h2>Confirm you’ve received this vehicle</h2><p class="mut sm">${h(j.make || '')} ${h(j.reg)} · delivered by ${h(j.company?.name)} to ${h(j.drop.addr)}</p>
  ${j.awaitSite ? `<div class="note warn sm">Dropped off with no one on site: ${h(j.signatures?.deliver?.flagged)}. Please check the vehicle and sign.</div>` : '<div class="note ok sm">Receipt confirmed. Thank you.</div>'}
  <h3>Delivery notes</h3>${noteList(j)}<h3 style="margin-top:12px">Damage sheet</h3>${damageView(j)}
  ${j.awaitSite ? `<button class="btn pri wide" data-a="sign" data-ctx="site" data-s="deliver" data-v="${j.id}"><i class="ti ti-signature"></i> Sign to confirm receipt</button>` : ''}</div>`;
}

function vSheet(j) {
  return `<div class="sheet"><div class="row"><h1>Job sheet · ${h(j.ref)}</h1><button class="btn noprint" data-a="print"><i class="ti ti-printer"></i> Print or save as PDF</button></div>
  <div class="facts">${[['Vehicle', `${j.make || ''} ${j.reg}`], ['Weight', vText(j)], ['Route', `${j.pickup.addr} → ${j.drop.addr}`], ['Recovery company', j.company?.name || ''], ['Driver and truck', `${j.driver?.name || ''} · ${j.truck?.reg || ''}`], ['Passengers', paxText(j)], ['Logged', dt(j.createdAt)]].map(([l, v]) => `<div><span>${l}</span>${h(v)}</div>`).join('')}</div>
  <h3>Damage sheet</h3>${damageView(j)}<h3 style="margin-top:12px">Delivery notes</h3>${noteList(j)}<div class="sigs" style="margin-top:12px">${sigBox(j, 'collect')}${sigBox(j, 'deliver')}</div>${photosCard(j, false)}</div>`;
}

// ---------- modals ----------
function vModal() {
  const m = S.modal;
  if (m.kind === 'sign') {
    const j = m.job;
    const roles = m.ctx === 'control' ? ['Control room for the customer'] : m.ctx === 'customer' ? ['Vehicle driver', 'Vehicle owner'] : m.stage === 'collect' ? ['Vehicle driver', 'Vehicle owner', 'Passenger'] : ['Garage staff', 'Storage yard staff', 'Bodyshop staff', 'Vehicle owner'];
    return `<div class="mbox"><h3>${m.stage === 'collect' ? 'Authorise the recovery and confirm vehicle condition' : 'Confirm delivery'}</h3>
    <p class="mut sm">${m.stage === 'collect' ? `I authorise ${h(j.company?.name || 'the recovery company')} to recover ${h(j.make || '')} ${h(j.reg)} from ${h(j.pickup.addr)} to ${h(j.drop.addr)}, and agree the vehicle’s condition as recorded on the damage sheet below.` : `Vehicle ${h(j.reg)} received at ${h(j.drop.addr)} in the condition recorded on the damage sheet.`}</p>${damageView(j)}
    ${m.stage === 'deliver' ? `<h4 style="margin-top:12px">Delivery notes</h4>${noteList(j)}` : ''}
    <div class="g2" style="margin-top:10px"><label>Full name<input id="sgn" value="${h(m.stage === 'collect' && m.ctx !== 'control' ? j.customer?.name || '' : '')}"></label><label>Signing as<select id="sgr">${roles.map(r => `<option>${r}</option>`).join('')}</select></label></div>
    ${m.stage === 'deliver' ? `<label style="margin-top:8px">Garage, storage yard or site name<input id="sgs" value="${h(String(j.drop.addr || '').split(',')[0])}"></label><label style="margin-top:8px">New damage noticed at delivery (leave blank if none)<input id="sgd"></label>` : ''}
    <canvas id="pad" width="560" height="180" aria-label="Signature pad"></canvas><p class="err" id="serr"></p>
    <div class="acts"><button class="btn pri" data-a="savesig">Save signature</button><button class="btn" data-a="clearpad">Clear</button><button class="btn" data-a="close">Cancel</button></div></div>`;
  }
  if (m.kind === 'reason') {
    return `<form class="mbox form" data-f="reason"><h3>${h(m.title)}</h3>${m.opts ? `<label>Reason<select name="r">${m.opts.map(o => `<option>${h(o)}</option>`).join('')}</select></label>` : '<label>Reason<textarea name="r" rows="3" required></textarea></label>'}
    <p class="err" id="rerr"></p><div class="acts"><button class="btn pri">${h(m.ok)}</button><button class="btn" type="button" data-a="close">Back</button></div></form>`;
  }
  if (m.kind === 'change') {
    return `<form class="mbox form" data-f="change"><h3>Request a change</h3><p class="mut sm">The control room approves or rejects it. The job stays as it is until then.</p>
    <label>What’s changed?<select name="type"><option>Waiting time</option><option>Storage days</option><option>Extra miles</option><option>Different drop-off</option><option>Extra equipment</option><option>Other</option></select></label>
    <label>Details<input name="text" required maxlength="255" placeholder="Waited 45 minutes for police to clear the scene"></label><label>Extra charge in £ (optional)<input name="amount" type="number" min="0" step="0.01" inputmode="decimal"></label>
    <p class="err" id="rerr"></p><div class="acts"><button class="btn pri">Send request</button><button class="btn" type="button" data-a="close">Back</button></div></form>`;
  }
  if (m.kind === 'damage') {
    const d = m.job.damage || {};
    const z = m.zones;
    const night = (() => { const hr = new Date().getHours(); return hr >= 17 || hr < 7; })();
    const sel = (id, opts, val) => `<select id="${id}">${opts.map(o => `<option ${o === val ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
    return `<div class="mbox wide"><h3>Damage sheet · ${h(m.job.make || '')} ${h(m.job.reg)}</h3><p class="mut sm">Record every mark before loading. Tap an area of the car to jump to it. The customer signs to agree this sheet, and it locks once signed.</p>
    <div class="dmg"><div class="car">${carSvg(z, true)}</div><div class="zl">${ZONES.map(([k, l]) => `<label>${l}<select id="z-${k}" data-dz="${k}">${DT.map(t => `<option ${z[k] === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`).join('')}</div></div>
    <div class="g2"><label>Light and weather${sel('dl', ['Daylight', 'Night or poor light', 'Rain', 'Night and rain'], d.light || (night ? 'Night or poor light' : 'Daylight'))}</label><label>Fuel or charge${sel('df', ['Full', '3/4', '1/2', '1/4', 'Reserve', 'Unknown'], d.fuel || 'Unknown')}</label>
    <label>Mileage<input id="dmi" inputmode="numeric" value="${h(d.mileage || '')}" placeholder="48210"></label><label>Keys handed over${sel('dk', ['None', '1 key', '2 keys', 'Left in the vehicle'], d.keys || '1 key')}</label></div>
    <label class="ck" style="margin-top:10px"><input type="checkbox" id="dnp" ${d.noPhotos || (!m.job.damage && night) ? 'checked' : ''}> Photos not possible (dark, rain or unsafe to stop)</label>
    <label class="ck"><input type="checkbox" id="ddirty" ${d.dirty ? 'checked' : ''}> Vehicle dirty or wet, so some damage may not be visible</label>
    <label style="margin-top:8px">Personal items left in the vehicle<input id="dit" value="${h(d.items || '')}" placeholder="Child seat, laptop bag"></label><label style="margin-top:8px">Notes<textarea id="dn" rows="2" placeholder="Old dent on offside rear door, about 5 cm">${h(d.notes || '')}</textarea></label>
    <p class="err" id="derr"></p><div class="acts"><button class="btn pri" data-a="savedmg">Save damage sheet</button><button class="btn" data-a="close">Cancel</button></div></div>`;
  }
  if (m.kind === 'gateway') {
    const g = (S.data.gateways || []).find(x => x.id === m.p);
    return `<form class="mbox form" data-f="gateway" data-p="${h(g.id)}"><h3>${g.connected ? 'Edit' : 'Connect'} ${h(g.name)}</h3>
    <p class="mut sm">Get these from your ${h(g.name)} dashboard. Keys are stored encrypted and never shown again in full. ${g.connected ? 'Leave a field blank to keep the saved value.' : ''}</p>
    <label>Mode<select name="mode"><option value="test" ${g.mode !== 'live' ? 'selected' : ''}>Test (no real money)</option><option value="live" ${g.mode === 'live' ? 'selected' : ''}>Live</option></select></label>
    ${g.fields.map(f => `<label>${h(f.label)}<input name="f_${h(f.key)}" ${f.secret ? 'type="password" autocomplete="new-password"' : 'autocomplete="off"'} ${g.connected ? `placeholder="${h(f.saved)}"` : 'required'}></label>`).join('')}
    <p class="err" id="rerr"></p><div class="acts"><button class="btn pri">Save ${h(g.name)} keys</button><button class="btn" type="button" data-a="close">Cancel</button></div></form>`;
  }
  if (m.kind === 'password') {
    return `<form class="mbox form" data-f="password"><h3>${m.forced ? 'Set your own password' : 'Change password'}</h3>${m.forced ? '<p class="sm">You logged in with a temporary password. Choose your own to carry on.</p>' : ''}
    <label>Current password<input name="current" type="password" autocomplete="current-password" required></label><label>New password (at least 10 characters)<input name="next" type="password" autocomplete="new-password" minlength="10" required></label>
    <p class="err" id="rerr"></p><div class="acts"><button class="btn pri">Save password</button>${m.forced ? '' : '<button class="btn" type="button" data-a="close">Cancel</button>'}</div></form>`;
  }
  return '';
}

// ---------- actions ----------
const busy = async (fn, errEl) => {
  if (S.busy) return;
  S.busy = true;
  try { await fn(); } catch (e) { if (errEl && $(errEl)) $(errEl).textContent = e.message; else toast(e.message); } finally { S.busy = false; }
};
const findJob = id => {
  const n = Number(id);
  if (S.link?.job?.id === n) return S.link.job;
  if (S.data.detail?.id === n) return S.data.detail;
  if (S.data.job?.id === n) return S.data.job;
  return S.data.jobs?.jobs.find(j => j.id === n) || S.data.alerts?.alerts.find(j => j.id === n);
};

async function setPin(lat, lng) {
  await busy(async () => {
    await api('POST', `/api/link/${linkToken}/details`, { lat, lng });
    toast('Pin saved. The recovery companies can see it.');
    await reload();
  });
}

const A = {
  gwOpen: d => { S.modal = { kind: 'gateway', p: d.p }; render(); },
  gwOff: d => busy(async () => { await api('POST', `/api/platform/gateways/${d.p}/disconnect`, { owner: S.platOwner }); toast('Disconnected'); await reload(); }),
  gwLink: d => busy(async () => { await api('POST', `/api/gateways/${d.p}/create-link`); }),
  plDisable: d => busy(async () => { await api('POST', `/api/companies/${d.v}/paylink-disabled`, { disabled: d.on === '1' }); toast(d.on === '1' ? 'Payment link switched off' : 'Payment link switched on'); await reload(); }),
  makeInv: d => busy(async () => { const r = await api('POST', `/api/incidents/${d.v}/invoice`); toast(`Invoice ${r.number} created`); await reload(); }),
  bulkInv: () => busy(async () => {
    const r = await api('POST', '/api/invoices/bulk');
    toast(`${r.created.length} invoice${r.created.length === 1 ? '' : 's'} created${r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped.map(x => `${x.ref}: ${x.reason}`).join('; ')})` : ''}`);
    await reload();
  }),
  viewInv: d => busy(async () => { S.doc = { kind: 'invoice', data: await api('GET', `/api/invoices/${d.v}`) }; render(); scrollTo(0, 0); }),
  closeDoc: async () => { S.doc = null; await reload(); },
  invPaid: d => busy(async () => { await api('POST', `/api/invoices/${d.v}/paid`); S.doc.data = await api('GET', `/api/invoices/${d.v}`); toast('Marked as paid'); render(); }),
  invVoid: d => { S.modal = { kind: 'reason', on: 'void', id: d.v, title: 'Void this invoice', ok: 'Void invoice' }; render(); },
  statement: () => busy(async () => {
    const m = $('#stmtMonth')?.value || ym();
    S.stmtMonth = m;
    const r = monthRange(m);
    const q = new URLSearchParams({ from: r.from, to: r.to });
    if (S.user.role === 'control') q.set('companyId', S.invF.companyId);
    S.doc = { kind: 'statement', data: await api('GET', `/api/statement?${q}`) }; render(); scrollTo(0, 0);
  }),
  repPreset: async d => { S.repF.preset = d.v; await reload(); },
  csv: () => {
    const cols = [['ref', 'Job'], ['createdAt', 'Logged'], ['type', 'Type'], ['status', 'Status'], ['make', 'Make'], ['reg', 'Registration'], ['pickup', 'Pickup'], ['drop', 'Drop-off'], ['company', 'Recovery company'], ['price', 'Price'], ['extras', 'Extras'], ['total', 'Total ex VAT'], ['vat', 'VAT invoiced'], ['invoice', 'Invoice'], ['invoiceStatus', 'Invoice status'], ['paid', 'Paid'], ['collector', 'Customer pays'], ['customerAmount', 'Customer amount'], ['customerPaid', 'Customer paid'], ['customerRef', 'Customer payment ref']];
    const cell = (k, v) => { const x = k === 'createdAt' ? new Date(v).toLocaleString('en-GB') : k === 'paid' || k === 'customerPaid' ? (v ? 'Yes' : 'No') : k === 'collector' ? ({ client: 'Control room', company: 'Recovery company', none: 'No charge' }[v] || '') : k === 'type' || k === 'status' ? (LB[v] && k === 'status' ? LB[v] : cap(v)) : v ?? ''; const t = String(x); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const csv = [cols.map(c => c[1]).join(','), ...S.data.report.jobs.map(j => cols.map(([k]) => cell(k, j[k])).join(','))].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
    a.download = `recoveryhub-jobs-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
  },
  fs: d => {
    const i = Math.max(0, Math.min(SCALES.length - 1, SCALES.indexOf(S.scale) + Number(d.v)));
    S.scale = SCALES[i];
    document.documentElement.style.setProperty('--scale', S.scale);
    store.set('rh_scale', S.scale);
    render();
  },
  theme: () => {
    const next = isNight() ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    store.set('rh_theme', next);
    render();
  },
  logout: () => { setToken(null); location.href = '/'; },
  pw: () => { S.modal = { kind: 'password' }; render(); },
  close: () => { S.modal = null; render(); },
  ctab: async d => { S.ctab = d.v; S.creds = null; await reload(); },
  ptab: async d => { S.ptab = d.v; S.creds = null; await reload(); },
  sel: async d => { S.sel = d.v || null; S.taxi = null; render(); if (S.sel) await reload(); },
  newinc: () => { S.sel = 'new'; render(); },
  sort: d => { S.sort = d.v; render(); },
  copy: async d => { try { await navigator.clipboard.writeText(d.v); toast('Copied'); } catch { toast('Copy failed. Select the link and copy it.'); } },
  print: () => window.print(),
  resendCust: d => busy(async () => { await api('POST', `/api/incidents/${d.v}/resend-customer`); toast('Link sent to the customer'); await reload(); }),
  resendSite: d => busy(async () => { await api('POST', `/api/incidents/${d.v}/resend-site`, {}); toast('Link sent to the drop-off site'); await reload(); }),
  award: d => busy(async () => {
    const r = await api('POST', `/api/incidents/${d.v}/award`, { quoteId: Number(d.q) });
    toast(r.overweight ? 'Awarded. Check the truck can carry this vehicle.' : r.seatsShort ? 'Awarded. Use the taxi panel for passengers they can’t take.' : 'Awarded. The other companies have been told.');
    await reload();
  }),
  paid: d => busy(async () => { await api('POST', `/api/incidents/${d.v}/paid`); await reload(); }),
  decide: d => busy(async () => { await api('POST', `/api/changes/${d.v}/decide`, { status: d.r }); await reload(); }),
  docs: d => busy(async () => { await api('POST', `/api/companies/${d.v}/docs`, { valid: d.on === '1' }); await reload(); }),
  cancel: d => { S.modal = { kind: 'reason', on: 'cancel', id: d.v, title: 'Cancel this job', ok: 'Cancel job' }; render(); },
  withdraw: d => { S.modal = { kind: 'reason', on: 'withdraw', id: d.v, via: d.via, title: 'Withdraw your quote', ok: 'Withdraw quote' }; render(); },
  handback: d => { S.modal = { kind: 'reason', on: 'handback', id: d.v, title: 'Hand this job back', ok: 'Hand back', opts: ['Truck broken down', 'No driver available', 'Can’t reach the location in time', 'Vehicle too heavy for our trucks', 'Other'] }; render(); },
  flag: d => {
    S.modal = d.s === 'collect'
      ? { kind: 'reason', on: 'flag', stage: 'collect', id: d.v, title: 'Why can’t the customer sign?', ok: 'Flag and continue', opts: ['Customer taken to hospital', 'Police instruction', 'Customer left the scene', 'Customer refused to wait', 'Language barrier', 'Other'] }
      : { kind: 'reason', on: 'flag', stage: 'deliver', id: d.v, title: 'Why is no one signing at drop-off?', ok: 'Flag and complete drop-off', opts: ['Out-of-hours key drop', 'Site closed', 'Staff refused to sign', 'Left at owner’s address, owner not home', 'Other'] };
    render();
  },
  reqchg: d => { S.modal = { kind: 'change', id: d.v }; render(); },
  sign: d => { S.modal = { kind: 'sign', ctx: d.ctx, stage: d.s, job: findJob(d.v) }; render(); },
  clearpad: () => clearPad(),
  savesig: () => busy(async () => {
    const m = S.modal;
    const img = padData();
    const name = $('#sgn').value.trim();
    if (!name) throw new Error('Enter the signer’s name.');
    if (!img) throw new Error('Sign in the box first.');
    const body = { stage: m.stage, name, role: $('#sgr').value, img, site: $('#sgs')?.value, newDamage: $('#sgd')?.value };
    if (m.ctx === 'driver') { const p = S.gps || await currentPosition(4000); Object.assign(body, p || {}); await api('POST', `/api/driver/jobs/${m.job.id}/sign`, body); }
    else if (m.ctx === 'control') await api('POST', `/api/incidents/${m.job.id}/authorise`, body);
    else if (m.ctx === 'customer') await api('POST', `/api/link/${linkToken}/sign`, { ...body, code: m.code });
    else if (m.ctx === 'site') await api('POST', `/api/link/${linkToken}/sign`, body);
    S.modal = null; S.otp = null;
    toast(m.stage === 'deliver' && m.ctx === 'driver' ? 'Job complete. The job sheet has been sent.' : 'Signature saved');
    await reload();
  }, '#serr'),
  dmg: () => { const j = S.data.job; S.modal = { kind: 'damage', job: j, zones: j.damage ? { ...j.damage.zones } : Object.fromEntries(ZONES.map(z => [z[0], 'No damage'])) }; render(); },
  zfocus: d => { const s = $('#z-' + d.z); if (s) { s.focus(); s.scrollIntoView({ block: 'nearest' }); } },
  savedmg: () => busy(async () => {
    const m = S.modal;
    await api('POST', `/api/driver/jobs/${m.job.id}/damage`, {
      zones: m.zones, light: $('#dl').value, fuel: $('#df').value, mileage: $('#dmi').value, keys: $('#dk').value,
      noPhotos: $('#dnp').checked, dirty: $('#ddirty').checked, items: $('#dit').value, notes: $('#dn').value,
    });
    S.modal = null; toast('Damage sheet saved'); await reload();
  }, '#derr'),
  st: d => busy(async () => {
    const body = { status: d.s };
    if (d.s === 'enroute') Object.assign(body, S.gps || await currentPosition(5000) || {});
    await api('POST', `/api/driver/jobs/${d.v}/status`, body);
    await reload();
  }),
  geo: () => busy(async () => {
    const p = await currentPosition(10000);
    if (!p) { S.geoMsg = 'We couldn’t get your location. Allow location access, or tap the map where your vehicle is.'; render(); return; }
    S.geoMsg = '';
    await api('POST', `/api/link/${linkToken}/details`, p);
    toast(`Location shared, accurate to about ${Math.round(p.accuracy)} m`);
    await reload();
  }),
  otp: () => busy(async () => { const r = await api('POST', `/api/link/${linkToken}/otp`); S.otp = { devCode: r.devCode }; toast('Code sent by text'); render(); }),
  lookup: () => busy(async () => {
    const reg = $('#nreg').value.trim();
    const box = $('#vres');
    if (!reg) { box.className = 'note warn sm'; box.textContent = 'Enter a registration first.'; return; }
    const r = await api('GET', `/api/vehicle/${encodeURIComponent(reg)}`);
    if (!r.found) {
      box.className = 'note warn sm';
      box.textContent = r.configured ? `No match for ${reg.toUpperCase()}. Choose the vehicle type to fill in a typical weight.` : 'Vehicle lookup isn’t connected yet. Choose the vehicle type to fill in a typical weight.';
      $('#nsrc').value = 'estimated from vehicle type';
      return;
    }
    if (r.make) $('#nmake').value = r.make;
    if (r.body) $('#nbody').value = r.body;
    if (r.gvw) $('#ngvw').value = r.gvw;
    if (r.kerb) $('#nkerb').value = r.kerb;
    $('#nfuel').value = r.fuel || ''; $('#ncol').value = r.colour || ''; $('#nsrc').value = r.source || 'registration lookup';
    box.className = 'note ok sm';
    box.textContent = `${[r.year, r.make, r.colour, r.fuel, r.body].filter(Boolean).join(' · ')}${r.gvw ? ` · gross vehicle weight ${kg(r.gvw)}${r.gvwEstimated ? ' (typical)' : ''}` : ''}${r.kerb ? ` (kerb ${kg(r.kerb)}${r.kerbEstimated ? ', typical' : ''})` : ''}`;
  }),
  taxibook: d => busy(async () => {
    const q = S.taxi.quotes[Number(d.n)];
    const r = await api('POST', `/api/incidents/${d.v}/taxi-book`, { quote: q, from: S.taxi.from, to: S.taxi.to, pax: S.taxi.pax });
    S.taxi = null; toast(`Taxi booked, ref ${r.ref}. The customer has been texted.`); await reload();
  }),
};

const F = {
  platLink: async (f, v) => busy(async () => { await api('POST', '/api/platform/paylink', { owner: S.platOwner, link: v('link') }); toast('Payment link saved'); await reload(); }),
  gateway: async (f, v, fd) => busy(async () => {
    const fields = {};
    for (const [k, val] of fd.entries()) if (k.startsWith('f_') && String(val).trim()) fields[k.slice(2)] = String(val).trim();
    await api('POST', `/api/platform/gateways/${f.dataset.p}`, { owner: S.platOwner, mode: v('mode'), fields });
    S.modal = null; toast('Keys saved'); await reload();
  }, '#rerr'),
  collector: async (f, v) => busy(async () => {
    if (!v('collector')) throw new Error('Choose who collects payment');
    await api('POST', `/api/incidents/${f.dataset.v}/collector`, { collector: v('collector'), amount: v('amount') });
    toast(v('collector') === 'company' ? 'Saved. The recovery company has been asked to collect.' : 'Saved'); await reload();
  }),
  paylink: async (f, v) => busy(async () => {
    const url = f.dataset.ctx === 'company' ? `/api/portal/jobs/${f.dataset.v}/paylink` : `/api/incidents/${f.dataset.v}/paylink`;
    await api('POST', url, { amount: v('amount') }); toast('Payment link sent to the customer'); await reload();
  }),
  payrecv: async (f, v) => busy(async () => {
    const url = f.dataset.ctx === 'company' ? `/api/portal/jobs/${f.dataset.v}/payment-received` : `/api/incidents/${f.dataset.v}/payment-received`;
    await api('POST', url, { ref: v('ref') }); toast('Payment recorded'); await reload();
  }),
  settings: async (f, v, fd) => busy(async () => { S.data.settings = await api('POST', '/api/settings', Object.fromEntries(fd)); toast('Billing details saved'); render(); }),
  codetails: async (f, v, fd) => busy(async () => { await api('POST', '/api/portal/company', Object.fromEntries(fd)); toast('Details saved'); await reload(); }),
  login: async (f, v) => busy(async () => {
    const r = await api('POST', '/api/login', { username: v('u'), password: v('p') });
    setToken(r.token);
    S.user = r.user;
    await reload();
    if (r.user.mustChangePassword) { S.modal = { kind: 'password', forced: true }; render(); }
  }, '#lerr'),
  password: async (f, v) => busy(async () => { await api('POST', '/api/me/password', { current: v('current'), next: v('next') }); S.modal = null; toast('Password saved'); render(); }, '#rerr'),
  newinc: async (f, v, fd) => busy(async () => {
    const body = Object.fromEntries([...fd.entries()].filter(([k]) => k !== 'cond'));
    body.cond = fd.getAll('cond');
    const r = await api('POST', '/api/incidents', body);
    toast(`${r.ref} logged. Alerts sent.`);
    S.sel = r.id; await reload();
  }),
  addco: async (f, v, fd) => busy(async () => { const r = await api('POST', '/api/companies', Object.fromEntries(fd)); S.creds = { co: r }; await reload(); }),
  adduser: async (f, v, fd) => busy(async () => { const r = await api('POST', '/api/users', { ...Object.fromEntries(fd), isPlatform: fd.get('isPlatform') === '1' }); S.creds = { user: r }; await reload(); }),
  quote: async (f, v, fd) => busy(async () => {
    const body = Object.fromEntries(fd);
    if (f.dataset.via === 'link') await api('POST', `/api/link/${linkToken}/quote`, body);
    else await api('POST', `/api/portal/incidents/${f.dataset.v}/quote`, body);
    toast('Quote sent to the control room'); await reload();
  }),
  reason: async (f, v) => busy(async () => {
    const m = S.modal;
    const r = v('r');
    if (m.on === 'cancel') await api('POST', `/api/incidents/${m.id}/cancel`, { reason: r });
    if (m.on === 'withdraw') await api('POST', m.via === 'link' ? `/api/link/${linkToken}/withdraw` : `/api/portal/incidents/${m.id}/withdraw`, { reason: r });
    if (m.on === 'handback') await api('POST', `/api/portal/jobs/${m.id}/handback`, { reason: r });
    if (m.on === 'flag') await api('POST', `/api/driver/jobs/${m.id}/flag`, { stage: m.stage, reason: r });
    if (m.on === 'void') { await api('POST', `/api/invoices/${m.id}/void`, { reason: r }); S.doc = { kind: 'invoice', data: await api('GET', `/api/invoices/${m.id}`) }; }
    S.modal = null; toast('Done'); await reload();
  }, '#rerr'),
  change: async (f, v, fd) => busy(async () => { await api('POST', `/api/portal/jobs/${S.modal.id}/change`, Object.fromEntries(fd)); S.modal = null; toast('Request sent to the control room'); await reload(); }, '#rerr'),
  note: async (f, v) => busy(async () => {
    const url = S.user.role === 'driver' ? `/api/driver/jobs/${f.dataset.v}/notes` : `/api/portal/jobs/${f.dataset.v}/notes`;
    await api('POST', url, { text: v('t') }); toast('Note added'); await reload();
  }),
  pax: async (f, v) => busy(async () => {
    const r = await api('POST', `/api/driver/jobs/${f.dataset.v}/passengers`, { n: Number(v('n')) });
    toast(r.left ? 'The control room has been asked to arrange travel for the others' : 'Passengers confirmed'); await reload();
  }),
  addtruck: async (f, v, fd) => busy(async () => { await api('POST', '/api/portal/trucks', Object.fromEntries(fd)); toast('Vehicle added'); await reload(); }),
  adddriver: async (f, v, fd) => busy(async () => { const r = await api('POST', '/api/portal/drivers', Object.fromEntries(fd)); S.creds = { driver: r }; await reload(); }),
  cust: async (f, v, fd) => busy(async () => { await api('POST', `/api/link/${linkToken}/details`, Object.fromEntries(fd)); toast('Saved. The recovery companies can see this.'); await reload(); }),
  otp: async (f, v) => { S.modal = { kind: 'sign', ctx: 'customer', stage: 'collect', job: S.link.job, code: v('code') }; render(); },
  taxiq: async (f, v) => busy(async () => {
    const r = await api('POST', `/api/incidents/${f.dataset.v}/taxi-quotes`, { from: v('from'), to: v('to'), pax: Number(v('pax')), when: v('when') });
    S.taxi = { id: Number(f.dataset.v), ...r, from: v('from'), to: v('to'), pax: Number(v('pax')) }; render();
  }),
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]');
  if (!b || !A[b.dataset.a]) return;
  e.preventDefault();
  A[b.dataset.a](b.dataset);
});
document.addEventListener('submit', e => {
  const f = e.target;
  if (!F[f.dataset.f]) return;
  e.preventDefault();
  const fd = new FormData(f);
  F[f.dataset.f](f, n => String(fd.get(n) ?? '').trim(), fd);
});
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'nbody') {
    const vt = S.cfg.vehicleTypes.find(x => x[0] === t.value);
    if (vt && $('#nsrc').value !== 'registration lookup') {
      $('#ngvw').value = vt[2]; $('#nkerb').value = vt[1]; $('#nsrc').value = 'estimated from vehicle type';
      const b = $('#vres'); b.className = 'note sm'; b.textContent = `Typical for ${vt[0]}: about ${kg(vt[2])} gross vehicle weight (${kg(vt[1])} kerb). Adjust it if you know the exact figure.`;
    }
    return;
  }
  if (t.dataset.dz) {
    S.modal.zones[t.dataset.dz] = t.value;
    document.querySelector(`[data-zr="${t.dataset.dz}"]`)?.classList.toggle('dmg', t.value !== 'No damage');
    return;
  }
  if (t.dataset.up !== undefined && t.files?.length) {
    const ctx = t.dataset.up;
    const [kind, id] = ctx.split(':');
    const url = kind === 'link' ? `/api/link/${linkToken}/photos` : kind === 'control' ? `/api/incidents/${id}/photos` : kind === 'company' ? `/api/portal/jobs/${id}/photos` : `/api/driver/jobs/${id}/photos`;
    await busy(async () => {
      for (const f of t.files) {
        toast(`Uploading ${f.name}…`);
        await api('POST', url, { img: await resizeImage(f), label: f.name.replace(/\.[^.]+$/, '').slice(0, 40) });
      }
      toast('Photos added');
    });
    await reload();
    return;
  }
  if (t.dataset.ch === 'platOwner') { S.platOwner = t.value; await busy(reload); return; }
  if (t.dataset.ch === 'invF') { S.invF[t.dataset.k] = t.value; await busy(reload); return; }
  if (t.dataset.ch === 'repF') { S.repF[t.dataset.k] = t.value; await busy(reload); return; }
  if (t.dataset.ch === 'assignDriver') await busy(async () => { await api('POST', `/api/portal/jobs/${t.dataset.v}/assign`, { driverId: t.value ? Number(t.value) : null }); toast('Driver assigned and sent the job'); await reload(); });
  if (t.dataset.ch === 'assignTruck') await busy(async () => { await api('POST', `/api/portal/jobs/${t.dataset.v}/assign`, { truckId: Number(t.value) }); toast('Truck assigned'); await reload(); });
});

// ---------- start ----------
(async () => {
  try {
    S.cfg = await api('GET', '/api/config');
    document.title = S.cfg.appName;
    if (!linkToken && getToken()) {
      try { S.user = await api('GET', '/api/me'); } catch { setToken(null); }
    }
    await refresh();
    if (S.user?.mustChange) S.modal = { kind: 'password', forced: true };
  } catch (e) {
    $('#main').innerHTML = `<div class="empty">${h(e.status === 404 ? 'This link isn’t valid or has expired.' : e.message)}</div>`;
    return;
  }
  render();
  if (!sheetMode) setInterval(async () => { try { await refresh(); safeRender(); } catch { /* keep the last view */ } }, 10000);
})();
