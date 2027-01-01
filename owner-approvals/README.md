# Owner approvals: one place to say yes

A small web page of your own, for people who let AI agents work for them. Some steps should happen only when you say so: a deploy, a payment, a delete. You approve one exact step here, from your phone and for a limited time. The page signs the approval, and the gate beside your agent checks the signature before it says yes to the step.

- **To set it up from nothing,** on Windows and a phone, in 30 to 45 minutes: [SETUP.md](SETUP.md).
- **The gate** is in [agent-referee-mcp](https://github.com/ccheez34/agent-referee-mcp) (`gate/README.md`). It works with agents from any AI company. The records that this page signs are in that gate's format, `agent-referee-owner-approval-v2`: each approval names the seat it is for (an agent's name at its gate) and is used once.
- **It is separate from the Agent Referee service.** It runs in your own Cloudflare account, with its own Ed25519 key and your own token, and it calls nothing of ours.
- **The code** is three files in `src/`, with no packages to install. Its tests are in its repository, [agent-referee-server](https://github.com/ccheez34/agent-referee-server), as `test/approvals.test.ts`.

## What it does

**For you.** Everything but opening the page needs your token:
- `GET /`: the page, made for a phone. It loads nothing from elsewhere, never stores the token, and shows answers as plain text. A token pasted into another box by mistake is refused, never signed or shown. One sentence says what each tap did, or why something was refused. Every button is off while a request is out, and "Sign" rests for three seconds after an approval, so a double tap can't make two. The list stands at the end, so no other button moves when it changes. If an answer gets lost, the same tap gets the first approval back.
- `POST /approve`: signs `{format, type: "approval", member, action, target, target_sha256, policy_version, issued_at, expires_at, nonce, max_uses: 1}`.
  - `member`: the seat it's for, one of the policy's `members`. The gate of another seat refuses it.
  - `action`: one of the policy's owner-only actions.
  - `target` (plain printable characters, at most 200) and `target_sha256` (64 hex, or null): the gate compares both exactly, so the exact version goes in one of them, for example `my-app:production@<40-hex commit>` or a file's sha256.
  - It is used once. `count`, 1 to 20, signs that many, each with its own nonce. It expires after 0.25 hours at the least, and at most after the policy's `approval_max_hours` (never more than 24).
  - `request_id`, if you send one: the same id within a day gives the first approvals back, if every field and the policy version match and they are still live. Otherwise it is refused (409) and nothing is approved.
- `POST /revoke`: `{"nonce": ...}` takes one approval back, `{"all": true}` every live one. A nonce with no approval on file is refused, so a typo can't look like a revocation.
- `POST /freeze`: `{"on": true}` makes every gate refuse every owner-only step until `{"on": false}`. Revoking still works while frozen; approving doesn't. In an emergency, freeze first.
- `POST /policy`: `{version, members, actions?, approval_max_hours?}`, the same values as in the gate's policy file. `actions` must hold the seven that every gate keeps for the owner (`deploy`, `publish`, `payment`, `delete`, `secret`, `install`, `rule_change`); left out, they are those and `tag`, `rollback` and `feature_on`. Nothing can be approved before a policy is set.
- `POST /status`: the live approvals, the policy, and whether the page is frozen.

**For anybody:**
- `GET /approvals`: approvals and revocations in one list, which every gate reads. It is open, since the signatures are what counts. While frozen it answers 423 with `{"frozen": true}`, and 503 when the store can't be read; gates refuse in both cases.
- `GET /pubkey`: the public key, and its `key_id` (the first 16 characters of its sha256).

## How it keeps its promises

- **The key is made inside the page's own store,** the first time it is needed, and never leaves it. There is no key file and no key to paste.
- **The store builds and signs every record itself,** with its own clock and nonce, within the limits, under the policy in force, and never while frozen. It signs nothing that it is handed.
- **Each action runs as one turn,** so approvals, revocations and a freeze never mix. When storage fails, it answers in words and nothing is approved.
- **Nothing is dropped to make room.** Approvals are kept for 7 days past their expiry and revocations for 8 days, so a revocation always outlives its approval. Past 1,000 records the store refuses new approvals; revocations are always stored.
- **There is no lockout on wrong tokens.** A token of 32 or more random characters can't be guessed, and a lockout would let anybody keep you from revoking. A shorter token is never accepted. Let a password manager make it: one of ordinary words would also block every target that has 16 letters of it in a row.

## Limits to know

- **Whoever can deploy this page can change what it signs.** Keep its Cloudflare account away from the computer where your agents work. SETUP.md does.
- **The list is public.** Anybody can see the targets and times of the last week's approvals. Don't put secrets in a target: a revocation doesn't take it off the list.
- **Requests:** on Cloudflare's Free plan an account gets 100,000 a day. A flood could stop the page until midnight UTC. Gates then refuse, so nothing opens, but you couldn't approve or revoke. The Paid plan has no such daily stop, and a rate-limiting rule on `/approvals` holds a flood off.
- **Each gate counts uses in its own state folder,** so two gates under the same seat's name can each use an approval once.
- **Phishing:** a token that somebody else has works until you change it. Type it only at this page's own address.

## License

The **GNU Affero General Public License v3.0**, as for the whole repository; its text is in [LICENSE](LICENSE). You can use, study, change and share this page. If you change it and let other people use your version over a network, offer them your changed code under the same license.
