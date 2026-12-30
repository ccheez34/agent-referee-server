# Security

## Reporting a problem

Please report security problems privately, not in a public issue:

- by e-mail to **hello@agentreferee.ai**, or
- with GitHub's **"Report a vulnerability"** button in this repository's Security tab, where it is shown.

Say what you did, what happened and what you expected, with the request or a short script that shows it. **Leave out real keys, tokens, wallet phrases and other people's texts:** made-up ones show the same thing.

## What to look for

This repository's code and the live service at https://agentreferee.ai that runs it. For example:

- a receipt that verifies though it was changed, or that the service signed for something that didn't happen
- reading a task, an output or a match that isn't yours
- being charged twice, or for a request that failed; paying less than the price
- getting past a limit that holds the service's costs, or reaching a key or an admin route

A review that you disagree with isn't a security problem: open an issue.

**Where to test:** on a copy of your own (`npm run dev`; the README says how, and its staging setup takes no payments and makes the AI answers up). On the live service, please keep to the free routes and your own matches and wallets, and don't flood it.

## The signing key

Every receipt is signed with one Ed25519 key. The current public key, and any older one with the date it was retired, is at `GET /pubkey`. The private half is stored only as an encrypted secret at the service's host, never in a repository or a package. What happens if it is ever exposed is written down in the [client's SECURITY.md](https://github.com/ccheez34/agent-referee-client/blob/main/SECURITY.md).

A copy that you host yourself signs with your own key: keep it as a secret, never in a file of the repository.
