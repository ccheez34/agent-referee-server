// The owner's one-page form, made for a phone. No outside scripts, styles or fonts; the page never stores the token.
// Answers are shown as plain text (textContent), never as HTML. While a request is out every button is off, and "Sign"
// rests for three seconds after an approval, so a double tap can't make a second one; the list's own "Revoke" buttons rest
// after a revocation, when the next one moves under the finger. The list stands last, so no other button moves when it gets
// longer or shorter: a second tap at the same place would press whatever came there. A tap whose answer was lost sends the
// same request id again and gets the first approval back; changing any field makes a new id. The seats and the actions to
// choose from come from the stored policy ("Show them" loads them), and so does the longest time; a load that changes
// what was chosen makes a new request id. What a tap did stands in one sentence in the bar at the bottom of the screen
// (say), a refusal with its reason; the whole answer is kept below it, and the list is read again without touching either.
/** A phone's keyboard leaves these as they are typed: the gate compares them letter by letter. */
const AS_TYPED = 'autocapitalize="none" autocorrect="off" autocomplete="off" spellcheck="false"';
export const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Owner approvals</title><style>
:root{color-scheme:light dark}body{font:16px/1.4 system-ui,sans-serif;max-width:34rem;margin:1rem auto;padding:0 1rem}
label{display:block;margin:.6rem 0 .2rem}input,select,button{font:inherit;width:100%;box-sizing:border-box;padding:.5rem}
button{margin-top:.6rem}button:disabled{opacity:.5}pre{white-space:pre-wrap;word-break:break-all;font-size:13px}fieldset{margin-top:1rem}
.row{border-top:1px solid #8884;padding:.4rem 0;overflow-wrap:anywhere}.row button{width:auto;margin:.3rem 0 0}summary{margin-top:1rem}
#say{position:sticky;bottom:0;margin:1rem -1rem 0;padding:.7rem 1rem;background:Canvas;border-top:3px solid #8888;font-weight:600;overflow-wrap:anywhere}
#say.ok{background:#17683f;border-color:#17683f;color:#fff}#say.no{background:#b3261e;border-color:#b3261e;color:#fff}#say:empty{display:none}
</style></head><body><h1>Owner approvals</h1>
<p>Approve one exact action for a limited time. Every gate checks these records. Only type your token on this page's own address.</p>
<label>Your owner token<input id="t" type="password" autocomplete="off"></label>
<fieldset><legend>Approve</legend>
<label>For which seat (load them with "Show them" below)<select id="m"><option value="">(press Show them first)</option></select></label>
<label>Action (from the policy, after "Show them")<select id="a"><option value="">(press Show them first)</option></select></label>
<label>Target, exactly as the gate will ask for it<input id="g" ${AS_TYPED} maxlength="200" placeholder="e.g. my-app:production@&lt;40-hex commit&gt;"></label>
<label>Its sha256 (64 hex, optional)<input id="v" ${AS_TYPED} maxlength="64"></label>
<label>How many approvals (each is used once; 1-20)<input id="c" type="number" min="1" max="20" value="1"></label>
<label>Expires in hours (0.25-24)<input id="h" type="number" min="0.25" max="24" step="0.25" value="2"></label>
<button id="go">Sign this approval</button></fieldset>
<fieldset><legend>Live approvals</legend><p>They are listed at the end of this page.</p><button id="ls">Show them</button><button id="ra">Revoke every live approval</button></fieldset>
<fieldset><legend>Emergency</legend><button id="fz">Freeze: every gate refuses everything</button><button id="uf">Unfreeze</button></fieldset>
<fieldset><legend>Policy</legend><p>The gate's policy file must say exactly the same. Copy these from it, or choose them here first and copy them into it.</p><label>Its "version"<input id="p" ${AS_TYPED} maxlength="64" placeholder="e.g. my-gate-1"></label>
<label>Its "members", separated by commas<input id="pm" ${AS_TYPED} placeholder="e.g. planner, builder, checker"></label>
<label>Its owner-only actions, separated by commas (empty: the ten usual ones)<input id="pa" ${AS_TYPED}></label>
<label>Its "approval_max_hours" (empty: 24)<input id="ph" type="number" min="1" max="24"></label><button id="pv">Set it</button></fieldset>
<div id="list"></div>
<p id="say" role="status"></p>
<details><summary>The whole answer</summary><pre id="out"></pre></details>
<script>
const $=(i)=>document.getElementById(i);
let rid=crypto.randomUUID();
let busy=false,revokes=[];
function lock(on){busy=on;for(const b of document.querySelectorAll("button"))b.disabled=on}
function rest(buttons){for(const b of buttons)b.disabled=true;setTimeout(()=>{for(const b of buttons)b.disabled=busy},3000)}
function say(text,how){$("say").textContent=text;$("say").className=how}
const when=(iso)=>new Date(iso).toLocaleString();
async function ask(path,body){if(busy)return null;lock(true);try{const r=await fetch(path,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+$("t").value},body:JSON.stringify(body)});const text=await r.text();try{return {status:r.status,body:JSON.parse(text)}}catch(e){return {status:599,body:{error:"Cloudflare answered in this page's place ("+r.status+"). If that stays, your Cloudflare account shows why.",unsure:path!=="/status"}}}}catch(e){return {status:0,body:{error:String(e)}}}finally{lock(false)}}
async function tap(path,body,done){if(busy)return null;if(!$("t").value){say("Type your owner token first, at the top.","no");return null}if(/[^\\x20-\\xff]/.test($("t").value)){say("Your owner token has a character in it that can't be sent, for example a curly quote. Type it again.","no");return null}say("...","");const r=await ask(path,body);if(!r)return null;$("out").textContent=r.status+"\\n"+JSON.stringify(r.body,null,2);if(r.status===200)say(done(r.body),"ok");else say(r.status===0?"No answer. Look at your connection, then tap the same button again: nothing is done twice.":r.body.unsure?r.body.error+" It may be done or not: tap the same button again, nothing is done twice.":(r.status<500?"Refused: ":"Not done: ")+(r.body.error||r.status),"no");return r}
async function act(path,body,done){const r=await tap(path,body,done);if(!r)return null;const l=r.status===401?null:await ask("/status",{});draw(l&&l.status===200?l.body:null,r.status!==401);return r}
function row(rec){const p=rec.payload;const d=document.createElement("div");d.className="row";const t=document.createElement("div");t.textContent=p.member+" | "+p.action+" | "+p.target+(p.target_sha256?" | sha256 "+p.target_sha256.slice(0,12)+"...":"")+" | until "+when(p.expires_at)+" | nonce "+p.nonce;const b=document.createElement("button");b.textContent="Revoke";b.onclick=async()=>{await act("/revoke",{nonce:p.nonce},()=>"Revoked: "+p.member+", "+p.action+" "+p.target+".");rest(revokes)};revokes.push(b);d.append(t,b);return d}
function fill(sel,items){const old=sel.value;sel.replaceChildren();for(const x of items){const o=document.createElement("option");o.textContent=x;o.value=x;sel.append(o)}if(items.includes(old))sel.value=old;else rid=crypto.randomUUID()}
const line=(b)=>(b.frozen?"FROZEN. ":"")+"Policy: "+(b.policy?b.policy.version+", seats "+b.policy.members.join(", ")+", at most "+b.policy.max_hours+" hours":"not set yet (fill in the Policy box)")+". Live approvals: "+b.live.length+".";
function draw(b,note){const l=$("list");l.replaceChildren();revokes=[];const s=document.createElement("p");if(!b){if(note){s.textContent="The list couldn't be read. Press Show them.";l.append(s)}return}const pol=b.policy;if(pol){fill($("m"),pol.members);fill($("a"),pol.actions);$("h").max=String(pol.max_hours);if(Number($("h").value)>pol.max_hours){$("h").value=String(pol.max_hours);rid=crypto.randomUUID()}}s.textContent=line(b);l.append(s);for(const rec of b.live)l.append(row(rec))}
const signed=(b)=>{const p=b.approval.payload,n=b.approvals.length;return (b.repeat?"Signed before, nothing new: ":"Signed: ")+p.member+" may do this "+(n===1?"once":n+" times")+" until "+when(p.expires_at)+": "+p.action+" "+p.target+"."};
for(const i of ["m","a","g","v","c","h"])$(i).addEventListener("input",()=>{rid=crypto.randomUUID()});
$("go").onclick=async()=>{const r=await act("/approve",{member:$("m").value,action:$("a").value,target:$("g").value,target_sha256:$("v").value||null,count:Number($("c").value),expires_in_hours:Number($("h").value),request_id:rid},signed);if(r&&r.status===200){rid=crypto.randomUUID();rest([$("go")])}};
$("ls").onclick=async()=>{const r=await tap("/status",{},line);if(r)draw(r.status===200?r.body:null,false)};
$("ra").onclick=()=>act("/revoke",{all:true},(b)=>b.revoked+(b.revoked===1?" approval":" approvals")+" revoked.");
$("fz").onclick=()=>act("/freeze",{on:true},()=>"Frozen: every gate refuses every owner-only step until you unfreeze.");
$("uf").onclick=()=>act("/freeze",{on:false},()=>"Unfrozen: live approvals count again.");
const list=(v)=>v.split(",").map((x)=>x.trim()).filter(Boolean);
$("pv").onclick=async()=>{const b={version:$("p").value,members:list($("pm").value)};if($("pa").value.trim())b.actions=list($("pa").value);if($("ph").value)b.approval_max_hours=Number($("ph").value);await act("/policy",b,(x)=>"The policy is set: "+x.policy.version+", for "+x.policy.members.join(", ")+".")};
</script></body></html>`;

export const pageResponse = () =>
  new Response(PAGE, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
