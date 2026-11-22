// Realtid mellan telefonerna via en publik MQTT-server (ingen egen server, inget konto).
// Värden skickar hela spelläget; spelarna skickar små meddelanden (hej, buzz, svar).

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
export const ALPHA = 'ABCDEFGHJKLMNPRSTUVXYZ';
const PREFIX = 'musikquiz-hk/v1/';

export function brokerOverride() {
  // För test eller egen server: ?broker=wss://… eller localStorage 'mq.broker'
  let saved = '';
  try { saved = localStorage.getItem('mq.broker') || ''; } catch { /* */ }
  return new URLSearchParams(location.search).get('broker') || saved;
}
export function brokerFor(code) {
  return brokerOverride() || BROKERS[Math.max(0, ALPHA.indexOf(code[0])) % BROKERS.length];
}
export function makeCode(brokerIdx) {
  const firsts = [...ALPHA].filter((_, i) => i % BROKERS.length === brokerIdx);
  const r = (s) => s[Math.floor(Math.random() * s.length)];
  return r(firsts) + r(ALPHA) + r(ALPHA) + r(ALPHA);
}
export function cleanCode(s) {
  return (s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}

function connect(url, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const c = window.mqtt.connect(url, {
      clientId: 'mq_' + Math.random().toString(36).slice(2, 12),
      keepalive: 20, reconnectPeriod: 1500, connectTimeout: timeout, clean: true,
    });
    const to = setTimeout(() => { c.end(true); reject(new Error('Ingen kontakt med ' + url)); }, timeout + 500);
    c.once('connect', () => { clearTimeout(to); resolve(c); });
  });
}

function wire(c, onStatus) {
  c.on('connect', () => onStatus('on'));
  c.on('reconnect', () => onStatus('retry'));
  c.on('offline', () => onStatus('off'));
  c.on('close', () => onStatus('off'));
  c.on('error', () => {});
}

// Värd: väljer en server som svarar (eller den som rumskoden redan pekar på).
export async function hostTransport({ code, onMsg, onStatus = () => {} }) {
  let c = null;
  if (code) c = await connect(brokerFor(code), 8000);
  else if (brokerOverride()) { c = await connect(brokerOverride()); code = makeCode(0); }
  else {
    let lastErr;
    for (let i = 0; i < BROKERS.length && !c; i++) {
      try { c = await connect(BROKERS[i]); code = makeCode(i); } catch (e) { lastErr = e; }
    }
    if (!c) throw new Error('Kunde inte nå någon spelserver. Kontrollera internetanslutningen. (' + (lastErr?.message || '') + ')');
  }
  const base = PREFIX + code;
  const sub = () => c.subscribe(base + '/i', { qos: 1 });
  sub();
  c.on('connect', sub);
  wire(c, onStatus);
  c.on('message', (_t, payload) => { try { onMsg(JSON.parse(payload.toString())); } catch { /* skräp */ } });
  onStatus('on');
  return {
    code,
    publish(state) { c.publish(base + '/s', JSON.stringify(state), { qos: 0 }); },
    close() { c.end(true); },
  };
}

export async function playerTransport({ code, onState, onStatus = () => {} }) {
  const c = await connect(brokerFor(code), 8000);
  const base = PREFIX + code;
  let hello = null;
  const sub = () => { c.subscribe(base + '/s', { qos: 0 }); if (hello) send(hello); };
  const send = (msg) => c.publish(base + '/i', JSON.stringify(msg), { qos: 1 });
  sub();
  c.on('connect', sub);
  wire(c, onStatus);
  c.on('message', (_t, payload) => { try { onState(JSON.parse(payload.toString())); } catch { /* skräp */ } });
  onStatus('on');
  return {
    send,
    hello(msg) { hello = msg; send(msg); },
    close() { c.end(true); },
  };
}
