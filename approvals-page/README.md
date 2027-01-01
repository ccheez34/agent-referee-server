# The approvals page: one place to say yes, with a key on your own phone

A small web page of your own, for people who let AI agents work for them. Some steps should happen only when you say so: a deploy, a payment, a delete. An agent's gate stops such a step and says what it needs. You see it here as a card, and your phone signs that card with a passkey, after your face, your finger or your PIN. The gate checks the signature and lets the step through, once.

- **To set it up from nothing,** on Windows and a phone, in 30 to 45 minutes: [SETUP.md](SETUP.md).
- **The page holds no key.** It checks what was signed, keeps it and hands it to the gates. Each gate checks it again by itself, against the keys that its own policy names, so not even this page can approve anything.
- **It is separate from the Agent Referee service.** It runs in your own Cloudflare account and calls nothing of ours.
- **The code** is six files in `src/`, one of them only a list of types, with no packages to install. Its tests are in its repository, [agent-referee-server](https://github.com/ccheez34/agent-referee-server), as `test/approvals-page.test.ts` and `test/owner-signature.test.ts`.

*It takes the place of the older page in the same repository, `owner-approvals`, which still signs with a key of its own. The two share nothing: another name, another address, another store.*

## What gets signed

A few lines of plain text, the card. This one is an approval:

```
agent-referee-owner-approval-v3
Step: publish
Target: npm:my-app@1.2.0
File: my-app-1.2.0.tgz
Size: 48213 bytes
Version: 1.2.0
sha256: a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1
For: agent
Policy: my-gate-1
Made: 2026-12-30T19:00:00.000Z
Ends: 2026-12-30T20:00:00.000Z
Number: 0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f
```

- **The phone signs the sha256 of exactly these bytes.** Each card has one spelling, so a text that a person reads one way can't be read in another by a gate.
- **The lines from `Step` to `Policy` are the gate's own words.** You paste them, or tap a link that brings them along behind `#ask=`. The page adds the times and the number.
- **It says so where no gate has seen a file:** `File: not seen by the gate`.
- **One signature is for one agent.** Only a batch of rules (`rule_change` on `rules-batch:<name>`) may name several.
- `src/owner-signature.mjs` is the one reader of such a card. The page, the gate and the check of a rules folder carry the same bytes of it.

What the page does for you is signed in the same way, on cards that no gate takes: opening the list, the freeze and its end, a new address for the gates, the spare key.

## What it answers

- `GET /`: the page. It loads nothing from elsewhere, keeps nothing in the browser and shows whatever it gets as plain text.
- `GET /pubkey`: the page's address and the public halves of your key and your spare. A gate's setup reads them once, and you compare them with your phone.
- `GET /approvals/<three groups of four letters and digits>`: what the gates read, approvals and revocations as they were signed. What was taken back isn't handed out any more. Without the last part there is nothing: 404. While frozen it answers 423 with `{"frozen": true}`, and 503 when the store can't be read. A gate refuses in each of these cases.
- `POST /card`: the text of a card for a wish of yours. It changes nothing and looks nothing up.
- `POST /sign`: a signed card, checked and then done.
- `POST /status`: the live approvals, your keys and the gates' address, for 15 minutes after a signature that opens it.
- `POST /token`: whether the setup token is right, before your phone makes a key.

## How it keeps its promises

- **The setup token works once,** for the first key. After that it opens nothing. Only a new token, which is set in the hosting account, begins a new setup, and that puts both old keys out and voids whatever they had approved.
- **One key and one spare, never a third.** Only the main key can bring a spare in or put another in its place.
- **A card is signed within 10 minutes after it was made,** a card of the page itself within 5, and each is taken once, by its number. An approval counts for 24 hours at the most.
- **Requests are done one after the other,** so an approval, a revocation and the freeze never mix. When the store fails, it says so and nothing is half done.
- **Nothing is dropped to make room.** Approvals are kept for 7 days after their end and revocations for 9 days, so a revocation always outlives what it took back. At 1,000 approvals the page refuses new ones.

## Limits to know

- **Whoever can deploy this page can show you one card and have another signed.** Keep its Cloudflare account away from the computer where your agents work. SETUP.md does.
- **The page keeps no rules.** Which steps wait for you, for whom and for how long at most stands in each gate's own policy.
- **The keys work at one address only.** Another name for the page, or a domain of your own in front of it, means a new setup.
- **On Cloudflare's Free plan** an account gets 100,000 requests a day. A flood could stop the page until midnight UTC. Gates then refuse, so nothing opens, but you couldn't approve or take back.
- SETUP.md ends with what this doesn't stop.

## License

The **GNU Affero General Public License v3.0**, as for the whole repository; its text is in [LICENSE](LICENSE). One file has freer terms, the MIT License, as its first lines say: `src/owner-signature.mjs`, so that a gate or any other program can carry it. You can use, study, change and share this page. If you change it and let other people use your version over a network, offer them your changed code under the same license.
