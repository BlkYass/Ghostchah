const SALT = new TextEncoder().encode("termchat-salt-v1");

async function deriveKey(roomCode: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(roomCode), "PBKDF2", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: SALT, iterations: 100_000, hash: "SHA-256" },
    raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}

export async function encryptMsg(text: string, roomCode: string): Promise<string> {
  const key = await deriveKey(roomCode);
  const iv  = crypto.getRandomValues(new Uint8Array(12));
  const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  const out = new Uint8Array(12 + buf.byteLength);
  out.set(iv); out.set(new Uint8Array(buf), 12);
  return btoa(String.fromCharCode(...out));
}

export async function decryptMsg(b64: string, roomCode: string): Promise<string> {
  const key   = await deriveKey(roomCode);
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const buf   = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12)
  );
  return new TextDecoder().decode(buf);
}
