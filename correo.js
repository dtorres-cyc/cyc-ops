// correo.js — Envío de correos por la API de Gmail
//
// Railway bloquea los puertos SMTP, así que se usa la API de Gmail por HTTPS,
// el mismo camino que ya usa el hub (cotizador, flota, cobranza). Usa las
// mismas credenciales que el hub:
//   GOOGLE_CREDENTIALS_JSON  credenciales OAuth de la app de Google (installed o web)
//   GOOGLE_TOKEN_JSON        token de la cuenta que envía (con refresh_token)
//   CORREO_FROM              opcional: dirección que figura como remitente
// Con CORREO_SIMULAR=true no envía nada: anota el correo en la consola (para
// probar en local).

function leerJson(nombre) {
  const v = process.env[nombre];
  if (!v) return null;
  try { return JSON.parse(v); } catch { console.warn(`[correo] ${nombre} no es un JSON válido`); return null; }
}

const simulado = () => process.env.CORREO_SIMULAR === 'true';

export function correoListo() {
  if (simulado()) return true;
  const c = leerJson('GOOGLE_CREDENTIALS_JSON'), t = leerJson('GOOGLE_TOKEN_JSON');
  return Boolean(c && (c.installed || c.web) && t && (t.refresh_token || t.access_token));
}

// Pide un access token nuevo con el refresh_token (duran una hora)
let cache = null;
async function accessToken() {
  if (cache && cache.vence > Date.now() + 60000) return cache.token;
  const creds = leerJson('GOOGLE_CREDENTIALS_JSON'), token = leerJson('GOOGLE_TOKEN_JSON');
  const app = creds?.installed || creds?.web;
  if (!app || !token) throw new Error('El envío de correo no está configurado');
  if (!token.refresh_token) return token.access_token;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: app.client_id, client_secret: app.client_secret, refresh_token: token.refresh_token, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Google no entregó acceso para enviar correo (${j.error || r.status})`);
  cache = { token: j.access_token, vence: Date.now() + (j.expires_in || 3600) * 1000 };
  return cache.token;
}

const b64 = s => Buffer.from(s, 'utf-8').toString('base64');
const encabezado = s => `=?UTF-8?B?${b64(s)}?=`;

// para: lista de correos. Devuelve el id del mensaje en Gmail.
export async function enviarCorreo({ para, asunto, html, nombreRemitente = 'Transportes CyC' }) {
  const destinatarios = (Array.isArray(para) ? para : [para]).filter(Boolean);
  if (!destinatarios.length) throw new Error('El correo no tiene destinatarios');
  if (simulado()) {
    console.log(`[correo] (simulado) Para: ${destinatarios.join(', ')} · Asunto: ${asunto} · ${html.length} caracteres`);
    return 'simulado';
  }
  const from = process.env.CORREO_FROM;
  const mensaje = [
    `To: ${destinatarios.join(', ')}`,
    from ? `From: ${encabezado(nombreRemitente)} <${from}>` : null,
    `Subject: ${encabezado(asunto)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ].filter(Boolean).join('\r\n') + '\r\n\r\n' + b64(html);
  const raw = Buffer.from(mensaje).toString('base64url');
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Gmail rechazó el correo: ${j.error?.message || r.status}`);
  return j.id;
}
