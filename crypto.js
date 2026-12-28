// Chiffrement identique à l'appli Android (data/Synchro.kt) : PBKDF2-SHA256 210 000 tours,
// sel « appli-rappel-v1 », 64 octets = clé AES-256-GCM + clé HMAC-SHA256.
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
const b64Octets = b => { let t = ''; for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(t); };
const deb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');

export async function clesDepuisPhrase(phrase) {
  const base = await crypto.subtle.importKey('raw', enc.encode(phrase.trim()), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('appli-rappel-v1'), iterations: 210000 }, base, 512));
  return clesDepuisOctets(bits.slice(0, 32), bits.slice(32));
}

export function clesEnTexte(c) { return b64(c.brut[0]) + ':' + b64(c.brut[1]); }
export function clesDepuisTexte(t) { const [a, b] = t.split(':'); return clesDepuisOctets(deb64(a), deb64(b)); }

async function clesDepuisOctets(ch, sig) {
  const aes = await crypto.subtle.importKey('raw', ch, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const mac = await crypto.subtle.importKey('raw', sig, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const c = {
    brut: [ch, sig],
    hmac: async t => hex(await crypto.subtle.sign('HMAC', mac, enc.encode(t))),
    idElement: async cle => (await c.hmac('id:' + cle)).slice(0, 32),
    chiffrer: async t => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const d = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, enc.encode(t));
      return { d: b64(d), iv: b64(iv) };
    },
    chiffrerOctets: async o => {           // photos et PDF
      const iv = crypto.getRandomValues(new Uint8Array(12));
      return { d: b64Octets(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, o))), iv: b64(iv) };
    },
    dechiffrerOctets: async (d, iv) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deb64(iv) }, aes, deb64(d))),
    dechiffrer: async (d, iv) => dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deb64(iv) }, aes, deb64(d))),
  };
  c.coffre = (await c.hmac('coffre')).slice(0, 40);
  return c;
}
