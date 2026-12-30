// A passkey made by a program, for tests: it signs what a page hands it, as a phone does after a face, a finger or a PIN,
// and can be told to do it wrong. Every key is made at run time and thrown away.
import { toText } from "../approvals-page/src/owner-signature.mjs";

const encoder = new TextEncoder();
export const PAGE = "https://approvals.example.org";
export const sha256 = async (data: Uint8Array | string) => new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? encoder.encode(data) : data));
export const join = (...parts: ArrayLike<number>[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
};
/** One of a signature's two numbers, as DER writes it. */
export const number = (v: Uint8Array) => {
  let i = 0;
  while (i < v.length - 1 && v[i] === 0) i++;
  v = v.slice(i);
  if (v[0] & 0x80) v = join([0], v);
  return join([2, v.length], v);
};
export const der = (raw: Uint8Array) => {
  const body = join(number(raw.slice(0, 32)), number(raw.slice(32)));
  return join([0x30, body.length], body);
};

export type Wrong = {
  /** Replaces fields of the browser's own data; undefined leaves one out. */
  client?: Record<string, unknown>;
  /** The browser's own data as bytes, instead of JSON. */
  clientBytes?: Uint8Array;
  host?: string;
  /** Touch 1, face, finger or PIN 4, a key that syncs 8, backed up 16. */
  marks?: number;
  more?: ArrayLike<number>;
  shape?: (raw: Uint8Array) => Uint8Array;
  /** Signs again until this holds of the raw signature. */
  until?: (raw: Uint8Array) => boolean;
};

export async function phone() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer);
  const name = [...(await sha256(spki))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const answer = async (challenge: string, wrong: Wrong = {}) => {
    const data: Record<string, unknown> = { type: "webauthn.get", challenge, origin: PAGE, crossOrigin: false, ...wrong.client };
    const client = wrong.clientBytes ?? encoder.encode(JSON.stringify(data));
    const auth = join(await sha256(wrong.host ?? PAGE.slice(8)), [wrong.marks ?? 0x1d, 0, 0, 0, 0], wrong.more ?? []);
    let raw: Uint8Array;
    do raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, join(auth, await sha256(client))));
    while (wrong.until && !wrong.until(raw));
    return { key: name, authenticator_data: toText(auth), client_data: toText(client), signature: toText((wrong.shape ?? der)(raw)) };
  };
  /** The card and this phone's signature on it. */
  const sign = async (card: string, wrong?: Wrong) => ({ card, signature: await answer(toText(await sha256(card)), wrong) });
  return { spki, key: toText(spki), name, answer, sign };
}
