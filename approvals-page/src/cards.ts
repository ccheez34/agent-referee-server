// The cards that only this page reads: opening it, its keys, the freeze. Like the cards that a gate reads
// (owner-signature.mjs), each is a few lines of plain text with one spelling, signed on the owner's phone and used once.
// Their first line differs, so a signature on one of these can never pass at a gate, nor one made for a gate here.
//
// makeCard() writes any card for the owner to sign. It takes the wish and the time and looks nothing up, so everybody may
// ask it: a card is only text. What counts is the signature under it.
import * as S from "./owner-signature.mjs";

export const PAGE_CARD = "agent-referee-owner-page-v1";
/** How long a card of the page may wait for its signature. */
export const PAGE_CARD_MS = 5 * 60_000;
/** For how many hours an approval may count. A gate's own policy may allow less. */
export const HOURS = [0.25, 0.5, 1, 2, 4, 8, 12, 24];

const PLAIN = ["open the page", "freeze", "lift the freeze", "make a new address for the gates"] as const;
export type PageCard = { page: string; made: string; number: string } & (
  | { do: (typeof PLAIN)[number] }
  | { do: "take the first key"; key: string }
  | { do: "take the spare"; key: string; instead: string | null }
);

const HEX64 = /^[0-9a-f]{64}$/;
const NUMBER = /^[0-9a-f]{32}$/;

const stop = (why: string): never => {
  throw new Error(why);
};
const isTime = (t: unknown) => typeof t === "string" && t.length === 24 && !Number.isNaN(Date.parse(t)) && new Date(t).toISOString() === t;
export const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function pageCard(c: PageCard): string {
  S.readPage(c.page);
  if (!isTime(c.made)) stop("the time isn't in its one form");
  if (!NUMBER.test(c.number)) stop("the number isn't 32 small hex characters");
  const lines: string[] = [];
  if (c.do === "take the first key" || c.do === "take the spare") {
    if (!HEX64.test(c.key)) stop("the key's name isn't 64 small hex characters");
    lines.push(`Key: ${c.key}`);
    if (c.do === "take the spare") {
      if (c.instead !== null && !HEX64.test(c.instead)) stop("the old key's name isn't 64 small hex characters");
      lines.push(`In place of: ${c.instead ?? "none"}`);
    }
  } else if (!PLAIN.includes(c.do)) stop("not something that this page does");
  return [PAGE_CARD, `Do: ${c.do}`, `Page: ${c.page}`, ...lines, `Made: ${c.made}`, `Number: ${c.number}`].join("\n");
}

/** What a card of the page says. Throws where it isn't one, or not in its one spelling. */
export function readPageCard(card: string): PageCard {
  const lines = card.split("\n");
  const of = (label: string) => lines.find((l) => l.startsWith(`${label}: `))?.slice(label.length + 2) ?? "";
  const key = of("Key"), instead = of("In place of");
  const more = { ...(key && { key }), ...(instead && { instead: instead === "none" ? null : instead }) };
  const c = { do: of("Do"), page: of("Page"), ...more, made: of("Made"), number: of("Number") } as PageCard;
  // Written again and compared: another first line, a line too many, twice, left out or in another place ends here.
  if (pageCard(c) !== card) stop("the card isn't in its one spelling");
  return c;
}

/** The card for a wish of the owner's, ready to be signed. Throws why there is none. */
export function makeCard(wish: any, page: string, now: number): string {
  const at = (ms: number) => new Date(now + ms).toISOString(), number = hex(16);
  if (wish?.do === "approve") {
    if (!HOURS.includes(wish.hours)) stop(`choose for how many hours it counts: ${HOURS.join(", ")}`);
    return S.cardFor(wish.asked, { made: at(0), ends: at(wish.hours * 3_600_000), number });
  }
  if (wish?.do === "take back") return S.revocationCard({ made: at(0), numbers: Array.isArray(wish.numbers) ? [...wish.numbers].sort() : wish.numbers });
  return pageCard({ do: wish?.do, page, key: wish?.key, instead: wish?.instead, made: at(0), number } as PageCard);
}
