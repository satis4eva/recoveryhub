// Sends SMS and WhatsApp through Twilio's REST API. Every message is stored in the messages table.
// Without Twilio credentials, messages are only logged (status "logged") so the app works in testing.
import { config } from '../config.js';
import { insert } from '../db.js';

export function toE164(phone) {
  let s = String(phone || '').replace(/[^\d+]/g, '');
  if (!s) return '';
  if (s.startsWith('00')) s = '+' + s.slice(2);
  else if (s.startsWith('0')) s = '+44' + s.slice(1);
  else if (!s.startsWith('+')) s = '+' + s;
  return s;
}

async function twilioSend(params) {
  const tw = config.twilio;
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${tw.sid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${tw.sid}:${tw.token}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `Twilio error ${r.status}`);
  return j.sid;
}

export async function send({ incidentId = null, toName = null, toPhone = null, channel = 'sms', body, link = null }) {
  const text = link ? `${body} ${link}` : body;
  const tw = config.twilio;
  let status = 'logged';
  let providerId = null;
  let error = null;
  let used = channel;

  if (tw.sid && tw.token && toPhone) {
    try {
      const to = toE164(toPhone);
      if (channel === 'whatsapp' && tw.whatsappFrom) {
        const p = { From: `whatsapp:${tw.whatsappFrom}`, To: `whatsapp:${to}` };
        if (tw.whatsappTemplateSid) {
          p.ContentSid = tw.whatsappTemplateSid;
          p.ContentVariables = JSON.stringify({ 1: text });
        } else {
          p.Body = text;
        }
        providerId = await twilioSend(p);
      } else {
        if (!tw.smsFrom) throw new Error('TWILIO_SMS_FROM is not set');
        used = 'sms';
        providerId = await twilioSend({ From: tw.smsFrom, To: to, Body: text });
      }
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = String(e.message || e).slice(0, 250);
    }
  } else if (!toPhone) {
    status = 'no_phone';
  }

  await insert('messages', {
    incident_id: incidentId, to_name: toName, to_phone: toPhone, channel: used, body, link,
    status, provider_id: providerId, error, created_at: Date.now(),
  });
  return { status, error };
}

export const sendMany = list => Promise.all(list.map(m => send(m)));
