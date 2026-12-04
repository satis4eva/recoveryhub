// Roadside workflow rules: status changes, damage sheet, passengers, signatures and delivery notes.
import { db, insert, update } from './db.js';
import { fail } from './http.js';
import { saveDataUrl } from './services/files.js';
import { send } from './services/notify.js';
import { audit, now, paxGo, link, signatureState, ZONES, DAMAGE_TYPES, clean, updateEta, getIncident } from './core.js';

const LIGHT = ['Daylight', 'Night or poor light', 'Rain', 'Night and rain'];
const notifyControl = (incidentId, body) =>
  insert('messages', { incident_id: incidentId, to_name: 'Control room', channel: 'app', body, status: 'logged', created_at: now() });

export async function changeStatus(inc, status, driver, pos = {}) {
  const sigs = await signatureState(inc.id);
  const dmg = await db.get('SELECT id FROM damage WHERE incident_id = ?', [inc.id]);
  const t = now();
  if (status === 'enroute') {
    if (inc.status !== 'awarded') fail(409, 'The job must be awarded before starting the journey');
    await update('incidents', inc.id, { status: 'enroute', truck_lat: pos.lat ?? null, truck_lng: pos.lng ?? null, truck_at: pos.lat != null ? t : null, eta_at: null, updated_at: t });
    await audit(inc.id, driver.name, 'Started journey');
    await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone,
      body: `${driver.name.split(' ')[0]} is on the way with your recovery truck. Track live:`, link: link.customer(inc.customer_token) });
    await updateEta(await getIncident(inc.id), true);
  } else if (status === 'onscene') {
    if (inc.status !== 'enroute') fail(409, 'Start the journey first');
    await update('incidents', inc.id, { status: 'onscene', eta_min: null, updated_at: t });
    await audit(inc.id, driver.name, 'Arrived on scene');
  } else if (status === 'loaded') {
    if (inc.status !== 'onscene') fail(409, 'You need to be on scene first');
    if (!dmg) fail(409, 'Complete the damage sheet first');
    if (!sigs.collect) fail(409, 'Get the customer’s signature first, or flag why they can’t sign');
    if (paxGo(inc) && inc.pax_picked == null) fail(409, 'Confirm how many passengers are travelling first');
    await update('incidents', inc.id, { status: 'loaded', eta_at: null, updated_at: t });
    await audit(inc.id, driver.name, 'Vehicle loaded, heading to drop-off');
    await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone,
      body: `Your vehicle is on its way to ${inc.drop_addr}. Track:`, link: link.customer(inc.customer_token) });
    await updateEta(await getIncident(inc.id), true);
  } else if (status === 'atdrop') {
    if (inc.status !== 'loaded') fail(409, 'Load the vehicle first');
    await update('incidents', inc.id, { at_drop: 1, eta_min: null, updated_at: t });
    await audit(inc.id, driver.name, 'Arrived at drop-off');
  } else {
    fail(400, 'Unknown status');
  }
}

export async function saveDamage(inc, b, driver) {
  if (inc.status !== 'onscene') fail(409, 'The damage sheet is filled in on scene');
  const sigs = await signatureState(inc.id);
  if (sigs.collect) fail(409, 'The damage sheet is locked once the collection signature step is done');
  const zones = {};
  for (const z of ZONES) zones[z] = DAMAGE_TYPES.includes(b.zones?.[z]) ? b.zones[z] : 'No damage';
  if (!LIGHT.includes(b.light)) fail(400, 'Choose the light and weather conditions');
  const noPhotos = !!b.noPhotos;
  if (!noPhotos) {
    const p = await db.get("SELECT COUNT(*) AS n FROM photos WHERE incident_id = ? AND by_role = 'driver'", [inc.id]);
    if (!Number(p.n)) fail(409, 'Add at least one photo, or tick Photos not possible');
  }
  const row = {
    zones: JSON.stringify(zones), light: b.light, fuel: clean.str(b.fuel, 20), mileage: clean.str(b.mileage, 20),
    keys_info: clean.str(b.keys, 40), no_photos: noPhotos ? 1 : 0, dirty: b.dirty ? 1 : 0, items: clean.str(b.items),
    notes: clean.text(b.notes), by_name: driver.name, updated_at: now(),
  };
  const existing = await db.get('SELECT id FROM damage WHERE incident_id = ?', [inc.id]);
  if (existing) await update('damage', existing.id, row);
  else await insert('damage', { incident_id: inc.id, created_at: now(), ...row });
  const n = Object.values(zones).filter(v => v !== 'No damage').length;
  await audit(inc.id, driver.name, `${existing ? 'Updated' : 'Completed'} damage sheet: ${n ? `${n} area${n > 1 ? 's' : ''} damaged` : 'no damage'}${noPhotos ? `, photos not possible (${b.light.toLowerCase()})` : ''}`);
}

export async function confirmPassengers(inc, n, driver) {
  if (inc.status !== 'onscene') fail(409, 'Confirm passengers on scene');
  const count = Math.max(0, Math.min(8, Math.round(Number(n) || 0)));
  await update('incidents', inc.id, { pax_picked: count, updated_at: now() });
  await audit(inc.id, driver.name, `Picked up ${count} passenger${count === 1 ? '' : 's'} of ${inc.pax}`);
  const left = paxGo(inc) - count;
  if (left > 0) await notifyControl(inc.id, `${inc.ref}: ${left} passenger${left === 1 ? '' : 's'} left at the scene. Arrange onward travel.`);
  return { left: Math.max(0, left) };
}

export async function addNote(inc, text, byName) {
  if (!['onscene', 'loaded', 'delivered'].includes(inc.status)) fail(409, 'Delivery notes are added from on scene onwards');
  const t = clean.text(text);
  if (!t) fail(400, 'Write a note first');
  await insert('notes', { incident_id: inc.id, by_name: byName, text: t, created_at: now() });
  await audit(inc.id, byName, 'Added a delivery note');
}

async function storeSignature(inc, stage, b, extra) {
  const name = clean.str(b.name, 160);
  if (!name) fail(400, 'Enter the signer’s name');
  const img = saveDataUrl(b.img, 'signature');
  await insert('signatures', {
    incident_id: inc.id, stage, name, role: clean.str(b.role, 80), site: clean.str(b.site, 160), img_path: img,
    lat: Number.isFinite(Number(b.lat)) && b.lat != null ? Number(b.lat) : null,
    lng: Number.isFinite(Number(b.lng)) && b.lng != null ? Number(b.lng) : null,
    new_damage: clean.str(b.newDamage), created_at: now(), ...extra,
  });
  return name;
}

// who: driver | client | customer | site
export async function sign(inc, stage, b, who, byName) {
  const sigs = await signatureState(inc.id);
  if (stage === 'collect') {
    if (inc.status !== 'onscene' && !(who !== 'driver' && ['onscene', 'loaded', 'delivered'].includes(inc.status))) fail(409, 'Collection is signed on scene');
    const dmg = await db.get('SELECT id FROM damage WHERE incident_id = ?', [inc.id]);
    if (!dmg) fail(409, 'The damage sheet must be completed first');
    if (sigs.collect?.img_path) fail(409, 'Collection is already signed');
    if (who === 'driver' && sigs.collect) fail(409, 'Collection has been flagged; the customer signs remotely');
    if (who !== 'driver' && !sigs.collect?.flagged_reason) fail(409, 'Remote signing is only for flagged collections');
    const name = await storeSignature(inc, 'collect', b, { remote: who === 'driver' ? 0 : 1, flagged_reason: sigs.collect?.flagged_reason || null });
    await audit(inc.id, byName, `Collection signed by ${name}${b.role ? ` (${b.role})` : ''}${who === 'client' ? ' on behalf of the customer' : who === 'customer' ? ', remotely after code check' : ''}`);
    return;
  }
  if (stage === 'deliver') {
    if (who === 'site') {
      if (!inc.await_site) fail(409, 'This delivery doesn’t need a site signature');
      const name = await storeSignature(inc, 'deliver', b, { remote: 1, flagged_reason: sigs.deliver?.flagged_reason || null });
      await update('incidents', inc.id, { await_site: 0, updated_at: now() });
      await audit(inc.id, byName, `Drop-off site confirmed receipt: ${name}${b.site ? `, ${b.site}` : ''}`);
      await notifyControl(inc.id, `${inc.ref}: ${b.site || name} confirmed receipt of ${inc.reg}.`);
      return;
    }
    await assertCanDeliver(inc, sigs);
    const name = await storeSignature(inc, 'deliver', b, {});
    await completeDelivery(inc, byName, `Delivery signed by ${name}${b.site ? `, ${b.site}` : ''}${b.role ? ` (${b.role})` : ''}`);
    if (b.newDamage) await audit(inc.id, name, `New damage noted at delivery: ${clean.str(b.newDamage)}`);
    return;
  }
  fail(400, 'Unknown signature stage');
}

async function assertCanDeliver(inc, sigs) {
  if (inc.status !== 'loaded' || !inc.at_drop) fail(409, 'Mark arrival at the drop-off first');
  if (sigs.deliver) fail(409, 'Delivery is already recorded');
  const n = await db.get('SELECT COUNT(*) AS n FROM notes WHERE incident_id = ?', [inc.id]);
  if (!Number(n.n)) fail(409, 'Add a delivery note first, such as where the vehicle and keys are');
}

async function completeDelivery(inc, byName, what, awaitSite = false) {
  await update('incidents', inc.id, { status: 'delivered', await_site: awaitSite ? 1 : 0, eta_min: null, updated_at: now() });
  await audit(inc.id, byName, what);
  await audit(inc.id, 'System', 'Job complete. Job sheet available from the customer and control room links');
  await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone,
    body: `Your vehicle ${inc.reg} has been delivered to ${inc.drop_addr}. Your job sheet:`, link: link.customer(inc.customer_token) });
}

export async function flag(inc, stage, reason, driver) {
  const r = clean.str(reason);
  if (!r) fail(400, 'Choose a reason');
  const sigs = await signatureState(inc.id);
  if (stage === 'collect') {
    if (inc.status !== 'onscene') fail(409, 'Flag the collection on scene');
    const dmg = await db.get('SELECT id FROM damage WHERE incident_id = ?', [inc.id]);
    if (!dmg) fail(409, 'Complete the damage sheet first');
    if (sigs.collect) fail(409, 'Collection is already recorded');
    await insert('signatures', { incident_id: inc.id, stage: 'collect', flagged_reason: r, remote: 0, created_at: now() });
    await audit(inc.id, driver.name, `Collection signature flagged: ${r}`);
    await send({ incidentId: inc.id, toName: inc.cust_name, toPhone: inc.cust_phone,
      body: 'Please authorise your vehicle recovery here:', link: link.customer(inc.customer_token) });
    return;
  }
  if (stage === 'deliver') {
    await assertCanDeliver(inc, sigs);
    await insert('signatures', { incident_id: inc.id, stage: 'deliver', flagged_reason: r, remote: 0, created_at: now() });
    await completeDelivery(inc, driver.name, `Dropped off without a signature: ${r}`, true);
    await send({ incidentId: inc.id, toName: inc.drop_addr, toPhone: inc.drop_phone,
      body: `${inc.reg} was dropped off at ${inc.drop_addr}. Please check it and confirm receipt:`, link: link.site(inc.site_token) });
    return;
  }
  fail(400, 'Unknown stage');
}
