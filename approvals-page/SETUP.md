# Set up your approvals page, from nothing

For one person with a phone and a Windows 11 computer. It takes 30 to 45 minutes and costs nothing.

**What you get:** a small web page of your own. When an AI agent wants to do something that only you may allow, you approve it there, from your phone, with your face, your finger or your PIN. **Your phone signs the approval with a key of its own.** The page has no key and can't approve anything. The gate on your computer (you set it up next) checks the signature and lets that one step through, once.

**Which agents it covers:** those that work in the cloud of an AI app, such as Claude's, and reach only the folders that you connect. An agent that can run commands on your computer by itself isn't covered yet: it could go around the gate.

**One rule above all: your key and your Cloudflare account stay off the computer where your agents work.** Never sign in to Cloudflare there. Part D says where your key may be saved.

**You need**
- a phone with an authenticator app, and with a password manager that isn't also on that computer. Chrome, Edge and iCloud show your phone's passwords on your computer too: if yours does, use a separate app. When the phone's browser offers to save a password from this guide, say no.
- **for the spare key,** one of these: a security key (a small stick that you hold to the phone or plug into it), or a second phone or tablet that belongs to another Apple or Google account. You can add it another day, but until then a lost phone costs you a new setup.
- the computer, with Windows 11.
- this folder, copied to your user folder as `approvals-page`, so that this file is `C:\Users\<you>\approvals-page\SETUP.md` (`%USERPROFILE%` in File Explorer's address bar opens your user folder). Don't put it inside a folder that you have connected to a chat: an agent could change the page before you put it online.
- this guide twice: on your phone, to read, and open on the computer, to copy the commands from (right-click `SETUP.md`, Open with, Notepad). Part B asks you to close your AI apps.
- paper.

**Write these down as you go:** the page's address, the five groups of your key and of your spare, the address for your gates. The gate's setup asks for them. Nobody can approve anything with them; the last one shows what you approved.

## A. A Cloudflare account (phone, 5 minutes)

Your page runs in a free account of your own at Cloudflare, a hosting company.

1. In your phone's browser, open `https://dash.cloudflare.com/sign-up`. Give your e-mail address and a new long password from your password manager.
   - **You see:** Cloudflare's dashboard.
2. Open Cloudflare's e-mail and tap the link in it.
   - **You see:** that your address is verified. Do this before step 3: without it, step 3 can lock you out.
3. Turn on two-factor sign-in. Tap the person icon, then Profile, then Authentication. Under Two-Factor Authentication tap Set up, and add **Mobile App Authentication**.
   - **It shows a QR code,** which this phone can't scan from its own screen: tap "Can't scan QR code" and copy the text code into your authenticator app.
   - Type the six digits that the app now shows into Cloudflare's page. **You see:** a list of backup codes.
   - **Write the backup codes on paper,** and on a second paper what your password manager asks for on a new phone. Without these two, a lost phone locks you out.
   - **Keep the two papers in different places.** Whoever has both can get into this account.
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
   - **Your page's address,** `https://approvals-page.` followed by the name you chose and `.workers.dev`, and `Current Version ID`. **Write the address down.**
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

## C. The setup token (phone, 3 minutes)

The token lets you bring your key in. It works once, and after that it opens nothing.

1. In your password manager, make a new password of 40 characters, letters and digits only. Call it "approvals page setup". The page takes none shorter than 32. If your app can't make one that long, put two together. Never let an AI chat make it up.
2. In your phone's browser, in Cloudflare's dashboard, go to Workers & Pages, then `approvals-page`, then Settings. Beside Variables and Secrets, tap Add.
   - Type: `Secret`
   - Variable name: `SETUP_TOKEN`
   - Value: the new password, with nothing before or after it
3. Tap Deploy.
   - **You see:** `SETUP_TOKEN` in the list, its value hidden.

## D. Your key (phone, 5 minutes)

Do this right after part C, on the same day.

1. Open your page's address on the phone, in Safari or Chrome itself, and bookmark it.
   - **You see:** `Owner approvals`, your page's address under it, and `Set up this page`.
   - **If it doesn't open:** a new address can take some minutes. Check it letter by letter, and try again.
   - **If it shows anything else,** stop. Somebody was there before you, or the address is another one.
2. Paste the setup token and tap **Go on**.
   - **You see:** `The token is right.`
   - **If the bar at the bottom says** `No setup token is set on this page yet`: part C isn't finished. Look whether you tapped Deploy, and whether the name is exactly `SETUP_TOKEN`.
   - **If it says** `That isn't the setup token`: copy it from your password manager again.
   - **If it says** that the token has fewer than 32 characters: do part C again with a longer one.
3. **First look at the computer where your agents work.** Your phone will save the key where it saves passwords: an iPhone in `Passwords` (iCloud Keychain), most Android phones in `Google Password Manager`. From there it goes to every device that is signed in to the same Apple or Google account, and that computer must not be one of them.
   - **With an iPhone:** press the computer's Windows key and type `iCloud`. If an app of that name is there and signed in, sign out of it.
   - **With an Android phone:** open Chrome on the computer. If your picture or your letter stands in the top right corner, tap it and sign out.
4. Tap **Make my key**. Your phone asks whether to save a passkey for this page. A passkey is a key that your phone keeps, and uses only after your face, your finger or your PIN. It is no password: say yes.
5. **You see** a card with the title `Your first signature`. Tap **Sign with my key**. Your phone may call it signing in: it means this card.
   - **You see in the bar,** in green: `This page has your key now. Next: a spare.`
   - **Write down** the five groups of four letters and digits after `Your key`. They are the beginning of the key's name, not the key.

## E. The spare (phone, 5 minutes)

The spare is a second key of yours, kept somewhere else. With it you can still stop everything, and approve, on the day when the phone is gone.

**If you don't see** `Your keys` **on your page:** tap **Open with my key** and sign. The page shuts its lists after 15 minutes, and whenever it is loaded again.

**With a security key:**
1. Under `Your keys`, tap **Make it on a security key**, and do what the phone says: hold the key to the phone or plug it in, touch it, and type its PIN. If it is new, the phone asks you to choose a PIN. **Save the PIN in your password manager, not on your paper:** whoever has the security key and its PIN can sign.
2. **You see** a card, `Take this key as your spare`. Tap **Sign with my key**, and sign with the phone's own key as in part D.
3. Tap **Try the spare**, then **Sign with the spare**. This time your phone asks for the security key.
   - **You see in the bar:** `The spare works. Setup is finished.`

**With a second phone or tablet:**
1. On that device, open your page's address. Tap `This device is to hold the spare`, then **Make a spare key here**, and say yes when it asks whether to save a passkey.
   - **You see:** five groups of four letters and digits, and a long text that begins with `spare-key:`.
   - **If it says** `The device that you chose already holds one of your keys`: it has the same Apple or Google account as your phone. Take another device, or a security key.
2. Tap **Send it to my phone,** and send the text to yourself, by mail or by a messenger. It is no secret.
3. On your phone, under `Your keys`, paste the text into the box and tap **Check this key**.
   - **Compare the five groups on both screens.** If one letter or digit differs, don't sign.
4. Tap **Sign with my key**.
5. On the second device, tap **Open with my key**, then **Sign with my key**.
   - **You see there:** `Open for 15 minutes.`
   - **A few seconds later, on your phone:** `The spare has signed. Setup is finished.`

**With either of them, write down** the five groups after `Your spare`.

## F. Try it (phone, 5 minutes)

1. Copy these six lines. A gate asks you with such a text. This one does nothing, since no gate asks for it.
   ```
   Step: deploy
   Target: test-step-1
   File: not seen by the gate
   sha256: none
   For: agent
   Policy: my-gate-1
   ```
   On your page, paste them under `Approve a step` and tap **Show me the card**.
   - **You see:** `deploy test-step-1`, and under it the card, with everything that you would sign. What its lines mean stands in the next part.
   - Below the card you can choose for how long it counts. Leave it at `1 hour`.
2. Tap **Sign with my key**.
   - **You see in the bar:** `Signed. agent may do this once until` and a time one hour from now.
3. The approval stands under `What is approved now`. (If a button **Open with my key** is there in its place, tap it and sign.) Tap **Take it back** under the approval, and sign.
   - **You see in the bar:** `Taken back.` The list says `Nothing.`
4. Tap **Freeze** and sign.
   - **You see:** `FROZEN since` and the time, under `What is approved now`.
   - Tap **Lift the freeze** and sign, and that line is gone.
5. **For your gate:** under `For your gates` stands an address that ends in three groups of four letters and digits. **Write down the whole address.** There is no l, no o, no 0 and no 1 in the three groups.

Your page works. The gate comes next. Its setup asks for the address and shows you the five groups of both keys: compare them with your paper before you say yes.

## When an agent needs your yes

Its gate gives it a text like the one in part F, or a link that brings the text along. Your agent passes it on to you.

1. **After a link, look at the address first.** It has to be your page's, letter by letter. If you aren't sure, open your bookmark and paste the text there.
2. **Read the card.** Its first line, in grey, only names the kind of card.
   - `Step` and `Target`: what will be done, and to what.
   - `File`, `Size`, `Version`, `sha256`: the file that the gate has seen. `not seen by the gate` is normal where there is none, as with a payment. Then the target alone says what it is about.
   - `For`: the agent that may do it. `Policy`: the version of your gate's rules, always the one that you know.
   - `Made` and `Ends`: in world time (UTC), hence the `Z`. The line above the card says the end in your time. Choose the shortest time that will do.
   - `Number`: with it the gate knows that it was used.
3. **Tap Don't sign when**
   - you didn't expect the step, or don't understand what it does,
   - the card says something else than your agent says,
   - somebody tells you that it's only a test. A test doesn't need you.
4. **Your phone's question is the same every time.** It names your page, never the step. What you approve stands on the card and nowhere else.
   - **Sign only on the screen that shows you the card.** Say no if your phone asks when you haven't just tapped its button, or if somebody gives you a QR code to scan for this page: then your page is open on another screen, with a card that you don't see.

What you have signed counts until it ends, without asking you again, once at each gate. Until then you can take it back.

## Later

- **A new version of this page:** put its files into the folder and do part B again. If it asks `Would you like to continue?` because something was changed in the dashboard, type `y`. Your keys and what you approved stay as they are.
- **Something looks wrong:** open your page, tap **Freeze** and sign. Every gate refuses until you lift it. With the security key you can do that on any phone that you trust. **With no key at hand,** quit the AI app on the computer, beside the clock too: that stops everything at once. If you can reach neither, what you have approved ends by itself, after 24 hours at the latest.
- **Your phone is gone, and you have the spare:**
  1. Open your page on the second device; with a security key, on any phone that you trust, a borrowed one too. Tap **Freeze** and sign with the spare. **You see:** `FROZEN since` and the time.
  2. Lock or erase the lost phone, at `icloud.com/find` or `android.com/find`.
  3. On the computer, end the lost key in the gate's settings, as the gate's own guide says. Do this before you go on: the gate is what stops an agent, and the page only brings it your signatures.
  4. On your new phone, sign in to Cloudflare. If the authenticator app was on the lost phone, use a backup code and set the app up again as in part A, step 3. Then set a new `SETUP_TOKEN` as in part C: tap the old one to change it. The list looks the same afterwards.
  5. Open your page there, tap `My phone is gone`, then **Set up this page anew,** and go on with part D at step 2. Both old keys are out with that, and whatever they had approved is void.
  6. Do part E again. The same security key or device will do. If you meet two passkeys called `Main key` or `Spare key` later on, the one with the older date opens nothing any more.
  7. On your new phone, tap **Lift the freeze** and sign. Cross out the old groups on your paper, write down the new ones, and give the gate the new keys. Then tap **Make a new address** and sign, and give the gate that address too: whoever has the lost phone may have read the old one.
- **Your phone and the spare are both gone:** quit the AI app on the computer first. Then steps 2 to 7 above.
- **Somebody got into your Apple or Google account:** the key may be in their hands too. Lock them out, then do the same as for a lost phone.
- **Somebody got into your Cloudflare account,** or has seen both of your papers: nothing on that page can be trusted any more. Quit the AI app, end both keys in the gate's settings, and start at part A with a new account.

## Take it off again

1. Take the gate off first, as its own guide says. A gate that can't read this page refuses every step that needs you.
2. On your phone, in Cloudflare's dashboard, go to Workers & Pages, then `approvals-page`, then Settings. At the bottom, tap Delete and type the name `approvals-page`. The page and its list are gone for good.
3. Delete the two passkeys, in your phone's password settings and on the spare, the folder `approvals-page` on your computer, and the setup token in your password manager. The Cloudflare account costs nothing if it stays.

## What it protects, and what it doesn't

An agent can't approve anything by itself: that takes your phone and your face, your finger or your PIN. What this doesn't stop:

- **A step swapped behind the prompt.** Face ID names the site, not the step. A page in the wrong hands can show one step and have another signed, once for each Face ID.
- **Somebody who gets into the owner's Apple or Google account.** The key travels with that account to the owner's other devices, and can be got back through it. Who has the account, with its codes and the phone's passcode, has the key. The log says whether a key is one that syncs; a hardware security key doesn't.
- **A false key at setup.** A page in the wrong hands on that day can show a key of its own. So the key is made right after the owner's own deploy of the page from a checked commit, and never on a day when something looks off.
- **An agent whose shell runs on your own computer** isn't covered yet.
- **Your page on another screen.** Anybody can open the page, also an agent with a browser on your computer. That computer can then ask your phone, and the phone names the site, never the step. So sign only on the screen that shows you the card, and say no to a question or a QR code that comes by itself.
- **Whoever has the gate's own computer.** Which keys count stands in a file there, and after a lost phone the way back goes through it by hand. So somebody who can write that file can put in a key of their own. Each start of the gate says which keys it goes by.
- **Who held the phone.** The log says which key gave a yes, never which person. Two people who share one phone's key count as one.
- **A yes typed in a chat.** Nothing here stands on that road.
- **An agent that has the owner's mouse and keyboard.** It can do at that computer what the owner does there by hand, and put in a key of its own that way too. Each start of the gate says which keys it goes by.
- **Somebody who has the gates' address** can read what is approved. They can approve nothing.
- **A step that never comes to the gate,** unless the service it goes to has a lock of its own.
- **A yes to the wrong thing.** A card shows facts and judges nothing.

*In other words: the owner is you. The log is the gate's own list of what it let through. A checked commit is one exact version of this folder that somebody has looked at. A shell is a program that runs commands.*

And three things to know:

- **Keep secrets out of a target.** Whoever has the gates' address can read what you approved in the last week. If the address got out, tap **Make a new address** and give it to your gates.
- **A flood of requests can stop the page until midnight UTC** on Cloudflare's free plan. Every gate refuses meanwhile, so nothing gets through, but you can't approve anything either.
- **An approval is used once at each gate.** A gate that is set up twice under one agent's name can use it once in each place.

*Cloudflare's own pages on the steps above: [two-factor sign-in](https://developers.cloudflare.com/fundamentals/user-profiles/2fa/), [signing in from another device](https://developers.cloudflare.com/changelog/post/2026-08-04-wrangler-login-device-flow/), [secrets](https://developers.cloudflare.com/workers/configuration/secrets/).*
