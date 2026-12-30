// The approvals page: a Worker of the owner's own. The owner's key is a passkey on their phone; nothing here can sign.
//   GET  /                   the page, for the owner's phone
//   GET  /pubkey             the public halves of the owner's key and the spare, and whether the page is frozen
//   GET  /approvals/<...>    what the gates read; the last part of the address stands on the page, once it is open
//   POST /card               the text of a card for the owner to sign; it changes nothing
//   POST /sign               a signed card: checked, then done
//   POST /status             the list, for a phone that has just signed
//   POST /token              whether the setup token is right, before a key is made
// One secret, set by the owner in the hosting account: SETUP_TOKEN. It works once.
import { makeCard } from "./cards.ts";
import { pageResponse } from "./page.ts";
import { ApprovalsStore } from "./store.ts";

export { ApprovalsStore };
export type Env = { SETUP_TOKEN?: string; STORE: { idFromName(name: string): any; get(id: any): { fetch(url: string, init: object): Promise<Response> } } };

const MOST_CHARACTERS = 65_536;
const answer = (status: number, body: string) =>
  new Response(body, { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
const no = (status: number, error: string) => answer(status, JSON.stringify({ error }));

export async function handle(req: Request, env: Env, clock: () => number = Date.now): Promise<Response> {
  const url = new URL(req.url), store = async (what: string, sent: object) => {
    const r = await env.STORE.get(env.STORE.idFromName("owner")).fetch(`https://store/${what}`, { method: "POST", body: JSON.stringify(sent) });
    return answer(r.status, await r.text());
  };
  // A passkey needs https, and the gates' address isn't for everybody on the way.
  if (url.protocol !== "https:") return req.method === "GET" && url.pathname === "/" ? Response.redirect(`https://${url.host}/`, 308) : no(403, "This page answers over https only.");
  if (req.method === "GET") {
    if (url.pathname === "/") return pageResponse();
    if (url.pathname === "/pubkey") return store("keys", {});
    if (url.pathname.startsWith("/approvals/")) return store("gates", { door: url.pathname.slice(11) });
    return no(404, "Nothing here.");
  }
  if (req.method !== "POST" || !["/card", "/sign", "/status", "/token"].includes(url.pathname)) return no(404, "Nothing here.");
  // A form on another site can't send this type.
  if (!/^application\/json\b/.test(req.headers.get("content-type") ?? "")) return no(415, "Send JSON.");
  let sent: any;
  try {
    const text = await req.text();
    if (text.length > MOST_CHARACTERS) return no(413, "That is too long.");
    sent = JSON.parse(text);
  } catch {
    return no(400, "That isn't JSON.");
  }
  if (url.pathname === "/card") {
    try {
      return answer(200, JSON.stringify({ card: makeCard(sent, url.origin, clock()) }));
    } catch (e) {
      return no(400, `There is no card for this: ${(e as Error).message}.`);
    }
  }
  return store(url.pathname.slice(1), { ...sent, page: url.origin, setup_token: env.SETUP_TOKEN });
}

export default { fetch: (req: Request, env: Env) => handle(req, env) };
