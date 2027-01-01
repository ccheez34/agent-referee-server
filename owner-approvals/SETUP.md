# Set up your approvals page, from nothing

For one person with a phone and a Windows 11 computer. It takes 30 to 45 minutes and costs nothing.

**What you get:** a small web page of your own. When an AI agent wants to do something that only you may allow, you approve it there, from your phone. The page signs your approval, and the gate on your computer (you set it up next) says yes to that one step, once.

**One rule above all: your Cloudflare account and your token stay on your phone.** Never sign in to that account, and never type the token, on the computer where your agents work. Whoever has either one can approve in your name.

**You need**
- a phone with an authenticator app, and with a password manager that isn't also on that computer. Chrome, Edge and iCloud show your phone's passwords on your computer too: if yours does, use a separate app. Two free ones for iPhone and Android, if you have none: Google Authenticator for the codes, and Bitwarden for the passwords. Install them on the phone only. When the phone's browser offers to save a password from this guide, say no.
- the computer, with Windows 11.
- this folder, copied to your user folder as `approvals-page`, so that this file is `C:\Users\<you>\approvals-page\SETUP.md` (`%USERPROFILE%` in File Explorer's address bar opens your user folder). Don't put it inside a folder that you have connected to a chat: an agent could change the page before you put it online.
- this guide twice: on your phone, to read, and open on the computer, to copy the commands from (right-click `SETUP.md`, Open with, Notepad). Part B asks you to close your AI apps.
- a sheet of paper.

**Write these down as you go:** the page's address, its `key_id`, the policy's version, your agents' names. The gate asks for them.

## A. A Cloudflare account (phone, 5 minutes)

Your page runs in a free account of your own at Cloudflare, a hosting company.

1. In your phone's browser, open `https://dash.cloudflare.com/sign-up`. Give your e-mail address and a new long password from your password manager.
   - **You see:** Cloudflare's dashboard.
2. Open Cloudflare's e-mail and tap the link in it.
   - **You see:** that your address is verified. Do this before step 3: without it, step 3 can lock you out.
3. Turn on two-factor sign-in. Tap the person icon, then Profile, then Authentication. Under Two-Factor Authentication tap Set up, and add **Mobile App Authentication**.
   - **It shows a QR code,** which this phone can't scan from its own screen: tap "Can't scan QR code" and copy the text code into your authenticator app.
   - Type the six digits that the app now shows into Cloudflare's page. **You see:** a list of backup codes.
   - **Write the backup codes on paper,** and beside them what your password manager asks for on a new phone. Without these two, a lost phone locks you out.
   - **Don't use Email Authentication.** An agent that can read your mail could then get in.

## B. Put the page online (computer and phone, 15 minutes)

1. On the computer, **quit every AI app,** the ones beside the clock too (right-click, Quit), and leave them closed until this part is done. For a few minutes, any program on the computer could use your Cloudflare account.
2. Press the Windows key, type `PowerShell` and press Enter.
   - **You see:** a window with a line that begins with `PS` and ends in `>`. Copy each command below as it stands, paste it there, and press Enter.
3. Is Node.js there? It runs Cloudflare's program.
   ```
   node --version
   ```
   - **You see:** `v22` or a higher number.
   - **If not** (red text, or a lower number): open `https://nodejs.org/en/download`, take the version marked LTS and **Windows Installer (.msi)**, open the file, and press Next to the end without changing anything. Then close the PowerShell window and open a new one.
4. Go to the folder.
   ```
   cd "$env:USERPROFILE\approvals-page"; dir
   ```
   - **You see:** `src`, `LICENSE`, `README.md`, `SETUP.md` and `wrangler.jsonc`.
   - **If not:** the folder lies elsewhere, or inside a second one, as after unzipping. `SETUP.md` must lie directly in `approvals-page` in your user folder.
5. This one line lets Cloudflare's program into your account, puts the page online, and shuts the door again. Copy the whole line.
   ```
   npx.cmd --yes wrangler@4.154.0 login --device --browser=false; if ($?) { npx.cmd --yes wrangler@4.154.0 deploy }; npx.cmd --yes wrangler@4.154.0 logout
   ```
   What you see, in this order:
   - **After a minute** `To authorize Wrangler, please visit:` with an address, and `enter the code:` with a short code. **On your phone,** open that address, sign in, type the code and allow it, within five minutes. Never open it on the computer. Then the computer says `Successfully logged in.`
   - **The first time** `Would you like to register a workers.dev subdomain now?` Type `y`, without Enter. Then type a name for your address, in small letters, digits and dashes, and press Enter. Anybody can see it, so don't use your own name. If it says that the name can't be used, take another one. Then `y` once more, without Enter.
   - **Your page's address,** `https://owner-approvals.` followed by the name you chose and `.workers.dev`, and `Current Version ID`. **Write the address down.**
   - **As the last line** `Successfully logged out.` From now on, nothing on this computer can change your page. You can open your AI apps again.
6. If it went differently:
   - **The code ran out, or no address came:** run the same line again.
   - **It offers to install skills for AI agents:** type `n`.
   - **A Cloudflare sign-in page opens on the computer:** don't sign in. Close it, click into the window, press Ctrl+C, and run the same line again.
   - **You stop in the middle, or the last line isn't there:** run this one before you open anything else. Closing the window doesn't log you out.
     ```
     npx.cmd --yes wrangler@4.154.0 logout
     ```
     `Successfully logged out.` and `Not logged in, exiting...` are both right: the door is shut.

## C. Your token (phone, 3 minutes)

The token is the password of your page. Only you know it.

1. In your password manager, make a new password of 40 characters, letters and digits only. Call it "approvals page". The page takes none shorter than 32. If your app can't make one that long, put two together. Never let an AI chat make it up.
2. In your phone's browser, in Cloudflare's dashboard, go to Workers & Pages, then `owner-approvals`, then Settings. Beside Variables and Secrets, tap Add.
   - Type: `Secret`
   - Variable name: `OWNER_TOKEN`
   - Value: the new password, with nothing before or after it
3. Tap Deploy.
   - **You see:** `OWNER_TOKEN` in the list, its value hidden.

## D. The page's key (phone and computer, 3 minutes)

The page makes itself a key to sign with. The gate needs its public half, to tell your approvals from forged ones.

1. On the phone, open your page's address with `/pubkey` at the end.
   - **You see:** one line with a `public_key` and a `key_id`.
   - **If it doesn't open:** a new address can take some minutes. Check it letter by letter, and try again.
2. On the computer, type the line below with your own address in it.
   ```
   Invoke-RestMethod https://owner-approvals.YOUR-NAME.workers.dev/pubkey
   ```
   - **You see:** the same two values.
3. Compare the `key_id` on both screens, all 16 characters. **Write it down.**
   - **If they differ, stop:** one of the two isn't your page. Check the address letter by letter.

The `key_id` is what you type when you set up the gate. It is no secret.

## E. Who may ask (phone, 3 minutes)

1. Open your page's address on the phone, now without `/pubkey`, and bookmark it.
   - **You see:** a page called "Owner approvals". A bar at the bottom of the screen will tell you what each tap did: green when it was done, red when it was refused.
2. Put the token in the first box, scroll down, and tap **Show them**.
   - **You see in the bar:** `Policy: not set yet (fill in the Policy box). Live approvals: 0.`
   - **If it says** `No owner token is set on this service`: part C isn't finished. Look whether you tapped Deploy, and whether the name is exactly `OWNER_TOKEN`.
   - **If it says** `That isn't the owner's token`: copy the token from your password manager again. If it still says so, do steps 2 and 3 of part C again: the token may have been saved there with a mistake.
   - **If it says** that the token is shorter than 32 characters: do part C again with a longer one.
3. Scroll down to **Policy**. You choose these now, and the gate gets the same ones later. Small letters, no spaces. The grey words in the boxes are only examples: type yours.
   - Its "version": `my-gate-1`
   - Its "members": the name of each agent that gets a gate, 10 characters at most. For one agent alone: `agent`. For a team, put commas between the names: `planner, builder, checker`.
   - Leave the other two boxes empty.
4. Tap **Set it**.
   - **You see in the bar:** `The policy is set: my-gate-1, for agent.`
   - **Write down** the version and the names exactly as they stand there.

## F. Try it (phone, 3 minutes)

1. Scroll up to **Approve**. (If you have closed the page: the token in the first box, then **Show them**.) Choose the seat `agent` and the action `delete`. As the target, type `test-step-1`. Leave the rest. Tap **Sign this approval**. Nothing gets deleted: this only tries the page.
   - **You see in the bar:** `Signed: agent may do this once until` and a time two hours from now.
2. Scroll to the end of the page. The approval stands in the list there. Tap **Revoke** under it.
   - **You see in the bar:** `Revoked: agent, delete test-step-1.` The list says `Live approvals: 0.`
3. Scroll up to **Emergency**. Tap **Freeze**, then **Unfreeze**.
   - **You see in the bar:** `Frozen: every gate refuses every owner-only step until you unfreeze.` The list begins with `FROZEN.` Then `Unfrozen: live approvals count again.`
4. Now without the token: type `test` into the first box and tap **Show them**.
   - **You see in the bar,** in red: `Refused: That isn't the owner's token.` Nobody gets any further without it. Close the page.

**For a real step later,** the agent tells you the action and the target, and sometimes a long code, the sha256. Put them into the boxes exactly as they stand there: the gate compares every letter. The code is no secret, so you can send it to your phone in any way you like. Before you sign, compare its first and last six characters with the window on the computer. Then tell the agent that you have signed.

Your page works. The gate comes next.

## Later

- **A new version of this page:** put its files into the folder and do part B again. If it asks `Would you like to continue?` because something was changed in the dashboard, type `y`. Your token, your policy and your key stay as they are.
- **Somebody may know your token:** tap Freeze at once. Then set a new token as in part C (tap the old `OWNER_TOKEN` to change it), put the new one in the page's first box, tap **Revoke every live approval**, and Unfreeze.
- **Your phone is lost:** use another phone, or a computer that no agent works on. Open your password manager there with what stands on the paper, sign in to Cloudflare with a backup code, change that password, set up two-factor sign-in again, and set a new token. Then freeze and revoke as above.
- **Somebody got into your Cloudflare account:** nothing in it can be trusted any more, the page's key least of all. Take the gate off at once, as its own guide says: it would go on trusting that key. Then start at part A with a new account, and set the gate up again with the new address and the new `key_id`. If your rules are signed too (the kit's read-only rules folder), take everything off first, by page 5 of the kit's guide: those rules carry the old key's signature, and a new gate won't take them.

## Take it off again

1. Take the gate off first, as its own guide says. A gate that can't read this page refuses every step that needs you.
2. On your phone, in Cloudflare's dashboard, go to Workers & Pages, then `owner-approvals`, then Settings. At the bottom, tap Delete and type the name `owner-approvals`. The page, its list and its key are gone for good.
3. Delete the folder `approvals-page` on your computer and the token in your password manager. The Cloudflare account costs nothing if it stays.

## What it protects, and what it doesn't

- An agent can't make an approval by itself as long as the token, the Cloudflare account and the page's code are out of its reach. That is what the rule at the top is for.
- The page signs what you tell it to. It can't know whether the step is a good idea.
- **The list of approvals is public.** Anybody who knows the address can read the targets and times of the last week. Keep secrets out of a target.
- **A flood of requests can stop the page until midnight UTC** on Cloudflare's free plan. Every gate refuses meanwhile, so nothing gets through, but you can't approve anything either.
- **An approval is used once at each gate.** A gate that is set up twice under one agent's name can use it once in each place.

*Cloudflare's own pages on the steps above: [two-factor sign-in](https://developers.cloudflare.com/fundamentals/user-profiles/2fa/), [signing in from another device](https://developers.cloudflare.com/changelog/post/2026-08-04-wrangler-login-device-flow/), [secrets](https://developers.cloudflare.com/workers/configuration/secrets/).*
