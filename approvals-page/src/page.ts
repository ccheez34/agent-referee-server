// The page itself, made for a phone. No outside script, style or font, and nothing is kept in the browser. Whatever comes
// from elsewhere is shown as text, never as HTML.
//
// One decision at a time: while a card is on the screen, nothing else is. What the phone signs is the sha256 of the very text
// that stands there. A link with "#ask=" and a gate's question behind it only fills in the box and shows the card; nothing
// but an approval can be reached that way.

import { hex } from "./cards.ts";

/** A phone's keyboard leaves these as they are typed. */
const AS_TYPED = 'autocapitalize="none" autocorrect="off" autocomplete="off" spellcheck="false"';

export const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Owner approvals</title><style>
:root{color-scheme:light dark;--ink:#16202b;--soft:#5b6673;--back:#f4f2ec;--card:#fff;--line:#d8d4c8;--go:#17603c;--stop:#a62720;--on:#fff}
@media(prefers-color-scheme:dark){:root{--ink:#ece9e1;--soft:#a3adb8;--back:#11161c;--card:#1a212a;--line:#36404c;--go:#2c8a5b;--stop:#c4473e}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{font:1.0625rem/1.5 system-ui,sans-serif;color:var(--ink);background:var(--back);max-width:36rem;margin:0 auto;padding:1.2rem 1rem 6rem}
header{padding:0 .2rem .4rem}h1{font-size:1.45rem;line-height:1.2;margin:0}h2{font-size:1.15rem;line-height:1.3;margin:0 0 .4rem;overflow-wrap:anywhere}
p{margin:.4rem 0}.soft,summary+p,li{color:var(--soft)}#host{overflow-wrap:anywhere;margin:.1rem 0 0}
main>*{display:block;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1rem;margin:.8rem 0 0}
label{display:block;margin:.7rem 0 0;font-weight:600}input,select,textarea,button{font:inherit;width:100%;color:inherit;border-radius:9px;padding:.65rem .75rem}
input,select,textarea{display:block;margin-top:.3rem;background:var(--back);border:1px solid var(--soft);font-weight:400}textarea,pre{font:.875rem/1.55 ui-monospace,Menlo,Consolas,monospace}
button{margin-top:.7rem;min-height:3rem;border:1px solid var(--soft);background:none;font-weight:600;cursor:pointer}
button.go{background:var(--go);border-color:var(--go);color:var(--on)}button.stop{background:var(--stop);border-color:var(--stop);color:var(--on)}button:disabled{opacity:.45}
:focus-visible{outline:3px solid #3b82f6;outline-offset:2px}h2:focus{outline:none}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:.7rem 0 0;padding:.8rem;background:var(--back);border:1px solid var(--line);border-radius:9px}pre span{color:var(--soft)}pre b{font-weight:700}
#card{border:2px solid var(--ink)}.row{border-top:1px solid var(--line);margin-top:.8rem;padding-top:.7rem;overflow-wrap:anywhere}
summary{cursor:pointer;font-weight:600;padding:.2rem 0}ul{padding-left:1.2rem;margin:.5rem 0 0}li{margin:.4rem 0}li b{color:var(--ink)}
#say{position:fixed;left:0;right:0;bottom:0;margin:0;padding:.8rem max(1rem,calc(50vw - 17rem)) calc(.8rem + env(safe-area-inset-bottom));background:var(--ink);color:var(--back);font-weight:600;overflow-wrap:anywhere}
#say.ok{background:var(--go);color:var(--on)}#say.no{background:var(--stop);color:var(--on)}#say:empty{display:none}
</style></head><body>
<header><h1>Owner approvals</h1><p id="host" class="soft"></p></header>
<main>
<section id="notice" hidden><h2 id="halt"></h2></section>

<section id="begin" hidden><h2>Set up this page</h2>
<div id="first"><p>Paste the setup token that you made for this page. It works once, and only for this.</p>
<label>Setup token<input id="token" type="password" ${AS_TYPED}></label><button id="try" class="go">Go on</button></div>
<div id="second" hidden><p>The token is right. Now this phone makes your key. It asks for your face, your finger or your PIN. Nobody else gets the key, not even this page.</p>
<button id="make" class="go">Make my key</button></div></section>

<section id="card" hidden><h2 id="title" tabindex="-1"></h2><p id="lead"></p><pre id="text"></pre>
<label id="long">It counts for<select id="hours"><option value="0.25">15 minutes</option><option value="0.5">30 minutes</option><option value="1" selected>1 hour</option><option value="2">2 hours</option><option value="4">4 hours</option><option value="8">8 hours</option><option value="12">12 hours</option><option value="24">24 hours</option></select></label>
<button id="sign" class="go">Sign with my key</button><button id="drop">Don't sign</button></section>

<section id="ask" hidden><h2>Approve a step</h2><p class="soft">Paste what your agent's gate asks for. You see the card before you sign it.</p>
<label>What the gate asks for<textarea id="asked" rows="8" ${AS_TYPED} placeholder="Step: ...&#10;Target: ...&#10;File: ...&#10;sha256: ...&#10;For: ...&#10;Policy: ..."></textarea></label>
<button id="show" class="go">Show me the card</button></section>

<section id="now" hidden><h2>What is approved now</h2><p id="state" class="soft"></p><button id="open">Open with my key</button><div id="list"></div><button id="none">Take all of them back</button></section>

<section id="stop" hidden><h2>Emergency</h2><p class="soft">A frozen page gives no gate an approval, until you lift the freeze.</p>
<button id="freeze" class="stop">Freeze</button><button id="lift">Lift the freeze</button></section>

<section id="keys" hidden><h2>Your keys</h2><div id="mine"></div><button id="test">Try the spare</button>
<details id="change"><summary>Make a spare, or a new one</summary><p>A second key of yours, kept somewhere else: on a security key, or on another phone or tablet with another Apple or Google account. A new spare takes the place of the old one.</p>
<button id="stick">Make it on a security key</button>
<label>Or paste what the other device shows<textarea id="other" rows="4" ${AS_TYPED} placeholder="spare-key:..."></textarea></label><button id="take">Check this key</button></details></section>

<section id="gates" hidden><h2>For your gates</h2><p class="soft">The address that they read. Whoever has it can see what you approve, and can approve nothing.</p>
<pre id="address"></pre><button id="copy">Copy it</button><button id="fresh">Make a new address</button></section>

<details id="device" hidden><summary>This device is to hold the spare</summary><p>Open this page on that device, not on the phone with your key. It makes a key of its own and shows a text. Send the text to your phone and paste it there, under "Your keys".</p>
<button id="offer">Make a spare key here</button><div id="offered" hidden><p id="groups"></p><pre id="made"></pre><button id="send">Send it to my phone</button></div></details>

<details id="lost" hidden><summary>My phone is gone</summary><p>If you have the spare, freeze first. Then set a new setup token for this page in your Cloudflare account, as you did the first time, and make a new key here. Both old keys are out with that, and what they had approved is void. Your gates get the new key by hand.</p><button id="anew">Set up this page anew</button></details>

<details id="limits" hidden><summary>What this page doesn't stop</summary><ul>
<li><b>A step swapped behind the prompt.</b> Face ID names the site, not the step. A page in the wrong hands can show one step and have another signed, once for each Face ID.</li>
<li><b>Somebody who gets into the owner's Apple or Google account.</b> The key travels with that account to the owner's other devices, and can be got back through it. Who has the account, with its codes and the phone's passcode, has the key. The log says whether a key is one that syncs; a hardware security key doesn't.</li>
<li><b>A false key at setup.</b> A page in the wrong hands on that day can show a key of its own. So the key is made right after the owner's own deploy of the page from a checked commit, and never on a day when something looks off.</li>
<li><b>An agent whose shell runs on your own computer</b> isn't covered yet.</li>
<li><b>Your page on another screen.</b> Anybody can open the page, also an agent with a browser on your computer. That computer can then ask your phone, and the phone names the site, never the step. So sign only on the screen that shows you the card, and say no to a question or a QR code that comes by itself.</li>
<li><b>Whoever has the gate's own computer.</b> Which keys count stands in a file there, and after a lost phone the way back goes through it by hand. So somebody who can write that file can put in a key of their own. Each start of the gate says which keys it goes by.</li>
<li><b>Who held the phone.</b> The log says which key gave a yes, never which person. Two people who share one phone's key count as one.</li>
<li><b>A yes typed in a chat.</b> Nothing here stands on that road.</li>
<li><b>An agent that has the owner's mouse and keyboard.</b> It can do at that computer what the owner does there by hand, and put in a key of its own that way too. Each start of the gate says which keys it goes by.</li>
<li><b>Somebody who has the gates' address</b> can read what is approved. They can approve nothing.</li>
<li><b>A step that never comes to the gate,</b> unless the service it goes to has a lock of its own.</li>
<li><b>A yes to the wrong thing.</b> A card shows facts and judges nothing.</li></ul></details>
</main>
<p id="say" role="status"></p>
<script>
const $=(id)=>document.getElementById(id);
const text=(b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
const bytes=(t)=>Uint8Array.from(atob(t.replace(/-/g,"+").replace(/_/g,"/")),(c)=>c.charCodeAt(0));
const sha=(b)=>crypto.subtle.digest("SHA-256",b);
const nameOf=async(key)=>[...new Uint8Array(await sha(bytes(key)))].map((b)=>b.toString(16).padStart(2,"0")).join("");
const groups=(name)=>name.slice(0,20).match(/.{4}/g).join(" ");
const when=(iso)=>new Date(iso).toLocaleString([],{weekday:"short",hour:"numeric",minute:"2-digit"});
const line=(card,label)=>(new RegExp("^"+label+": (.*)$","m").exec(card)||["",""])[1];
let busy=false,keys=[],pass="",live=[],mine=null,wish=null,challenge=null,signed=null,waiting=false,fresh=false;

function say(words,how){$("say").textContent=words;$("say").className=how||""}
const LEFT="You signed the last card, and no answer came: it may have been done all the same. Open your list and look.";
const REASONS={NotAllowedError:"Nothing was signed: your phone's question was closed, it ran out of time, or this device has none of your keys.",InvalidStateError:"The device that you chose already holds one of your keys. Take one with another Apple or Google account, or another security key.",AbortError:"Nothing was signed: the question was closed."};
async function run(f){if(busy)return;busy=true;fresh=false;for(const b of document.querySelectorAll("button"))b.disabled=true;
try{await f()}catch(e){say(REASONS[e.name]||e.message||String(e),"no")}
// A new card stands there for a second before a button answers, so the second tap of a double tap signs nothing and drops nothing.
if(fresh)await new Promise((go)=>setTimeout(go,1000));
// The choice of the time says what the card on the screen says, whatever was chosen meanwhile and also where a new card didn't come.
if(wish&&wish.ask.hours)$("hours").value=String(wish.ask.hours);
busy=false;for(const b of document.querySelectorAll("button"))b.disabled=false}
async function call(path,sent){let r,b;try{r=await fetch(path,sent?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(sent)}:{});b=await r.json()}
catch{throw new Error("No answer. Look at your connection, then press the same button again: nothing is done twice.")}
if(r.status!==200)throw Object.assign(new Error((r.status<500?"Refused: ":"No clear answer: ")+b.error),{status:r.status});return b}

// ---------- what is on the screen ----------
const VIEWS={notice:["notice"],begin:["begin"],card:["card"],shut:["ask","now","stop","device","lost","limits"],open:["ask","now","stop","keys","gates","limits"]};
function view(name){for(const part of document.querySelectorAll("main>*"))part.hidden=!VIEWS[name].includes(part.id);scrollTo(0,0)}
async function home(){const b=await call("/pubkey");keys=b.keys;wish=signed=null;$("hours").value="1";
if(b.page&&b.page!==location.origin){$("halt").textContent="Your keys work at "+b.page+" only. Open the page there.";return view("notice")}
if(!keys.length)return view("begin");
if(pass)try{draw(await call("/status",{pass}));return view("open")}catch(e){if(e.status!==401)throw e;pass=""}
$("state").textContent=frost(b)+"Your key opens the list, for 15 minutes.";$("list").replaceChildren();$("none").hidden=true;$("open").hidden=false;view("shut")}
const frost=(b)=>b.frozen?"FROZEN since "+new Date(b.frozen).toLocaleString()+": no gate gets an approval. ":"";
const el=(tag,words,cls)=>{const e=document.createElement(tag);e.textContent=words;if(cls)e.className=cls;return e};
function draw(b){live=b.live;$("open").hidden=true;$("none").hidden=live.length<2;$("address").textContent=b.gates;
$("state").textContent=frost(b)+(live.length?(b.frozen?"When you lift the freeze, these count again.":""):"Nothing. Your gates refuse every step that needs you.");
$("list").replaceChildren(...live.map((a)=>{const row=el("div","","row"),back=el("button","Take it back"),more=el("details","");
back.onclick=()=>run(()=>show(takeBack([a])));more.append(el("summary","The whole card"),el("pre",a.card));
row.append(el("b",line(a.card,"Step")+" "+line(a.card,"Target")),el("p","For "+line(a.card,"For")+", until "+when(line(a.card,"Ends"))+", signed with the "+a.key+" key.","soft"),more,back);return row}));
const spare=b.keys.find((k)=>k.role==="spare"),ready=!!spare&&!!spare.signed;$("test").hidden=ready||!spare;waiting=!ready&&!!spare;
if(ready)$("stop").after($("keys"));else $("ask").before($("keys"));
$("change").open=!spare;
$("mine").replaceChildren(...b.keys.map((k)=>{const row=el("div","","row");row.append(el("b",(k.role==="main"?"Your key: ":"Your spare: ")+groups(k.name)),el("p",(k.signed?(k.syncs?"It travels with an Apple or Google account.":"It stays on its device."):"It hasn't signed anything yet, so nobody knows whether it works.")+" Here since "+new Date(k.since).toLocaleDateString()+".","soft"));return row}));
if(!ready)$("mine").prepend(el("p",spare?"Setup isn't finished: the spare has to sign something once.":"Setup isn't finished: there is no spare yet. If you lose this phone, only your Cloudflare account leads back.","soft"))}

// ---------- a card, and its signature ----------
async function show(w){const {card}=await call("/card",w.ask),left=signed;wish=w;signed=null;
$("text").replaceChildren(...card.split("\\n").flatMap((l,i)=>{const at=l.indexOf(": ")+2;return [i?"\\n":"",el("span",at>1?l.slice(0,at):l),el("b",at>1?l.slice(at):"")]}));
if($("text").textContent!==card)throw new Error("This card can't be shown as it is.");
challenge=await sha(new TextEncoder().encode($("text").textContent));
$("title").textContent=w.title(card);$("sign").textContent=w.button||"Sign with my key";$("lead").textContent=w.lead(card);$("long").hidden=w.ask.do!=="approve";say(left?LEFT:"",left?"no":"");view("card");fresh=true;$("title").focus()}
$("sign").onclick=()=>run(async()=>{const w=wish;
if(!signed){const got=await navigator.credentials.get({publicKey:{challenge,rpId:location.hostname,userVerification:"required",allowCredentials:w.by.map((k)=>({type:"public-key",id:bytes(k.id)}))}});
const r=got.response,by=w.by.find((k)=>k.id===text(got.rawId));if(!by)throw new Error("Nothing was signed: that isn't one of your keys.");
signed={card:$("text").textContent,signature:{key:by.name,authenticator_data:text(r.authenticatorData),client_data:text(r.clientDataJSON),signature:text(r.signature)}}}
let b;try{b=await call("/sign",{...w.more,record:signed})}catch(e){if(e.status===401){signed=null;await home();if(mine&&keys.some((k)=>k.name===mine.name))return say("This page has your key already: only the answer got lost. Next: a spare.","ok")}else if(e.status<500){signed=null;await show(w)}throw e}
if(b.pass)pass=b.pass;const words=w.done(signed.card,b);wish=signed=null;view("shut");await home().catch(()=>{});say(words,"ok")});
$("drop").onclick=()=>run(async()=>{const left=signed;await home();say(left?LEFT:"Nothing was signed.",left?"no":"")});

// ---------- what a card is asked for ----------
const always=(words)=>()=>words;
const approve=()=>({ask:{do:"approve",asked:$("asked").value,hours:Number($("hours").value)},by:keys,title:(c)=>line(c,"Step")+" "+line(c,"Target"),
lead:(c)=>"You approve this once, for "+line(c,"For")+", until "+when(line(c,"Ends"))+", your time.",
done:(c,b)=>{$("asked").value="";$("hours").value="1";return (b.again?"It was signed before. ":"Signed. ")+line(c,"For")+" may do this once until "+when(line(c,"Ends"))+": "+line(c,"Step")+" "+line(c,"Target")+"."}});
const takeBack=(them)=>({ask:{do:"take back",numbers:them.map((a)=>a.number)},by:keys,title:always(them.length===1?"Take this approval back":"Take "+them.length+" approvals back"),
lead:always(them.map((a)=>line(a.card,"Step")+" "+line(a.card,"Target")+", for "+line(a.card,"For")).join("; ")+". From then on every gate refuses it, unless the step was done already."),done:always("Taken back.")});
const page=(what,title,lead,done,more)=>({ask:{do:what},by:keys,title:always(title),lead:always(lead),done:always(done),...more});
const open=(by)=>page("open the page","Open the list","It shows what is approved, your keys and your gates' address, on this device, for 15 minutes.","Open for 15 minutes.",{by});
const trial=(by)=>page("open the page","Try the spare","This signature is for the spare, not for the key on this phone. Your phone asks for the security key, or for the other device. The card only opens the list.","The spare works. Setup is finished.",{by,button:"Sign with the spare"});
const spare=(k,lead)=>page("take the spare","Take this key as your spare",lead,"",{done:()=>{$("other").value="";return "The spare is in. Now let it sign once: press Try the spare here, or Open with my key on its own device."},ask:{do:"take the spare",key:k.name,instead:(keys.find((x)=>x.role==="spare")||{name:null}).name},by:keys.filter((x)=>x.role==="main"),more:{key:k.key,id:k.id}});
const key=async(name,without,where)=>{const got=await navigator.credentials.create({publicKey:{rp:{id:location.hostname,name:"Owner approvals"},user:{id:crypto.getRandomValues(new Uint8Array(16)),name:name+", "+new Date().toLocaleString(),displayName:name},challenge:crypto.getRandomValues(new Uint8Array(32)),pubKeyCredParams:[{type:"public-key",alg:-7}],authenticatorSelection:{residentKey:"preferred",userVerification:"required",...where},excludeCredentials:without.map((k)=>({type:"public-key",id:bytes(k.id)})),attestation:"none"}});
const spki=got.response.getPublicKey&&got.response.getPublicKey();if(!spki)throw new Error("This device made a kind of key that the page can't take.");const k=text(spki);return {id:text(got.rawId),key:k,name:await nameOf(k)}};

const on=(id,f)=>{$(id).onclick=()=>run(f)};
on("show",()=>show(approve()));
$("hours").onchange=()=>run(()=>show(approve()));
on("open",async()=>{keys=(await call("/pubkey")).keys;await show(open(keys))});
on("test",()=>show(trial(keys.filter((k)=>k.role==="spare"))));
on("none",()=>show(takeBack(live.slice(0,200))));
on("freeze",()=>show(page("freeze","Freeze everything","No gate gets an approval any more, not even one that you signed before, until you lift the freeze.","Frozen. Every gate is refused until you lift the freeze.")));
on("lift",()=>show(page("lift the freeze","Lift the freeze","Whatever stands in your list of approvals counts again.","The freeze is lifted. Your approvals count again.")));
on("fresh",()=>show(page("make a new address for the gates","A new address for your gates","The old one stops at once: every gate refuses until it has the new one.","Your gates have a new address: put it into each gate's settings.")));
on("copy",async()=>{await navigator.clipboard.writeText($("address").textContent);say("Copied.","ok")});
on("try",async()=>{await call("/token",{token:$("token").value});$("first").hidden=true;$("second").hidden=false;say("")});
on("make",async()=>{mine=mine||await key("Main key",[]);await show(page("take the first key","Your first signature","It shows the page that the key is yours. The long line after Key is only its name. Your phone may call this signing in.","This page has your key now. Next: a spare.",{ask:{do:"take the first key",key:mine.name},by:[mine],more:{token:$("token").value,key:mine.key,id:mine.id}}))});
on("anew",async()=>{$("first").hidden=false;$("second").hidden=true;say("");view("begin")});
on("stick",async()=>{await show(spare(await key("Spare key",keys,{authenticatorAttachment:"cross-platform"}),"You sign this with your main key."))});
on("take",async()=>{const m=/^\\s*spare-key:([\\w-]+)\\.([\\w-]+)\\s*$/.exec($("other").value);if(!m)throw new Error("Paste the whole text that the other device shows. It begins with spare-key:");
const k={key:m[1],id:m[2],name:await nameOf(m[1])};await show(spare(k,"The other device has to show the same five groups: "+groups(k.name)+". If it doesn't, don't sign. You sign with your main key."))});
on("offer",async()=>{const k=await key("Spare key",keys);$("made").textContent="spare-key:"+k.key+"."+k.id;$("groups").textContent="Your phone has to show the same five groups: "+groups(k.name);$("offered").hidden=false;$("offer").hidden=true;say("The key is made. Your phone has to take it now.","ok")});
on("send",async()=>{const t=$("made").textContent;if(navigator.share)await navigator.share({text:t});else{await navigator.clipboard.writeText(t);say("Copied. Send it to your phone.","ok")}});

// ---------- the beginning ----------
async function asked(){const m=/^#ask=(.+)$/.exec(location.hash);if(!m)return;history.replaceState(null,"","/");$("asked").value=decodeURIComponent(m[1]);$("hours").value="1";if(keys.length&&$("notice").hidden)await show(approve())}
$("host").textContent=location.host;
addEventListener("hashchange",()=>run(asked));
// While the spare hasn't signed yet, the phone looks every five seconds whether it has, on its own device.
setInterval(async()=>{if(!waiting||!pass||busy||wish||document.hidden)return;const b=await call("/status",{pass}).catch(()=>null);
if(b&&!busy&&!wish&&b.keys.every((k)=>k.signed)){draw(b);say("The spare has signed. Setup is finished.","ok")}},5000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&!wish&&!$("now").hidden)run(home)});
run(async()=>{if(!window.PublicKeyCredential){$("halt").textContent="This browser can't use a passkey here. Open the page in Safari or Chrome itself.";return view("notice")}await home();await asked()});
</script></body></html>`;

/** Only the script and the styles above run: each answer carries a mark of its own for them, and a script from anywhere else
 * has none. */
export function pageResponse(): Response {
  const mark = hex(16);
  return new Response(PAGE.replace("<style>", `<style nonce="${mark}">`).replace("<script>", `<script nonce="${mark}">`), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${mark}'; style-src 'nonce-${mark}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
      "cross-origin-opener-policy": "same-origin",
      "permissions-policy": "publickey-credentials-get=(self), publickey-credentials-create=(self)",
      "referrer-policy": "no-referrer",
      "strict-transport-security": "max-age=31536000",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-robots-tag": "noindex",
    },
  });
}
