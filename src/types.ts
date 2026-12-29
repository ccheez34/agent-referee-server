export interface Env {
  MATCHES: DurableObjectNamespace;
  LEDGER?: DurableObjectNamespace; // agent records, and (in 16 shards) the daily per-caller counters
  GATES?: DurableObjectNamespace; // admission gates, one per AI provider pool (gate.ts)
  HEALTH?: DurableObjectNamespace; // pause switches, rare failure events, the unjudged-refund list (health.ts)

  // vars (wrangler.jsonc)
  PAY_TO: string; // your receiving wallet address (0x...) on the chosen network
  NETWORK: string; // "base-sepolia" for testing, "base" for real money
  FACILITATOR_URL?: string; // defaults to https://x402.org/facilitator (testnet only)
  PAYMENTS_ENABLED?: string; // "false" turns the paywall off for local testing
  REVIEW_PARALLEL_PER_ADDRESS?: string; // reviews one address may run at once beyond its remaining failure allowance (default 20)
  // Free sealed reviews (the operator pays): off unless the daily budget (USD, counted at list price) is above 0.
  FREE_REVIEW_DAILY_BUDGET_USD?: string;
  FREE_REVIEWS_PER_DAY?: string; // free single-reviewer reviews per address per UTC day (default 3)
  FREE_REVIEW3_PER_DAY?: string; // free review-3 reviews per address per UTC day (default 1)
  // The pre-judge (prejudge.ts): off unless PREJUDGE_ENABLED is "true" and free reviews have a budget (it shares it).
  PREJUDGE_ENABLED?: string;
  PREJUDGE_WRITERS?: string; // comma-separated writer models, the cheap class (default claude-haiku-5-5)
  PREJUDGE_PER_DAY?: string; // pre-judges per address per UTC day (default 3)
  PREJUDGE_GIVEBACKS_PER_DAY?: string; // pre-judges given back after a provider-side failure, per address per UTC day (default 2)
  PREJUDGE_COST_USD?: string; // what one counts against the shared free budget (default 0.01)
  TEAM_TOKEN?: string; // secret: the owner's team allowance token (sent as x-team-token); enables /team/*
  GITHUB_TOKEN?: string; // secret (optional): a read-only GitHub token for proof receipts' L1 checks, for a higher rate limit
  PROOF_L0_DAILY?: string; // proof receipts per team member per UTC day, level L0 (default 500)
  PROOF_L1_DAILY?: string; // the same for level L1 (default 200)
  TEAM_MEMBERS?: string; // comma-separated members allowed on /team/* (x-team-member): "name" or "name:usd" for its own daily budget, e.g. "S1,T3,T4,T5,2.0:0"
  TEAM_GROUPS?: string; // shared pools, a total each (not daily): "name=member,member:usd;..." e.g. "TB-run1=T3,T4,T5:8.00"
  TEAM_MEMBER_DAILY_USD?: string; // each member's daily review budget at list price (default 8.00)
  TEAM_DAILY_USD?: string; // the whole team's daily review budget at list price (default 40.00)
  INTERNAL_TOKEN?: string; // secret shared with the hosted MCP server (ChatGPT); enables /internal/free/*
  EXT_FREE_DAILY_BUDGET_USD?: string; // daily budget for free reviews sent by the hosted MCP server (off when unset)
  EXT_FREE_REVIEWS_PER_DAY?: string; // per hosted-server user per UTC day (default 3)
  EXT_FREE_REVIEW3_PER_DAY?: string; // per hosted-server user per UTC day (default 1)
  // Region rules (regions.ts): each a comma list of ISO codes ("CN", "UA-43") or "none", replacing that list's default.
  BLOCKED_REGIONS?: string; // every AI and paid route (default: US comprehensive sanctions, Crimea/Sevastopol/Donetsk/Luhansk, Tor)
  // BLOCKED_REGIONS_<COMPANY>: e.g. BLOCKED_REGIONS_ANTHROPIC, _OPENAI, _GOOGLE (defaults from their published lists)
  REGION_BLOCK?: string; // "off" turns the region rules off
  LONG_REVIEW_CHARS?: string; // task + output longer than this: light models (LIGHT_REVIEW_MODELS) sit out of reviews (default 6000)
  LIGHT_REVIEW_MODELS?: string; // comma list, default "claude-haiku-5-5"
  PAID_PAUSED?: string; // "true" refuses paid matches (before any payment) and points agents to demo mode
  USDC_PAUSED?: string; // "true" refuses every USDC payment (paid reviews and seats, invite seats, settle-up, creating a paid match); free reviews, demo matches and the team allowance keep working
  REVIEWS_PAUSED?: string; // "true" refuses sealed reviews only (before any payment)
  SETTLE_FAIL_PAUSE_AFTER?: string; // payments failing to settle after delivered work, per hour, before paid routes pause (default 5)
  GATES_ENABLED?: string; // "false" turns the admission gates off (they're on whenever GATES is bound)
  // GATE_SLOTS_<POOL>: concurrent AI calls per pool, e.g. GATE_SLOTS_OPENROUTER=20, GATE_SLOTS_ANTHROPIC_CLAUDE_OPUS_5_5=6
  STAGING?: string; // "true" only on the staging Worker: allows FAKE_AI and the x-test-caller header (never with NETWORK=base)
  FAKE_AI?: string; // staging only: "true" answers every AI call with a fake (see fakeai.ts)
  FAKE_AI_DELAY_MS?: string; // staging only: e.g. "2000-30000"
  LEDGER_TIMEOUT_MS?: string; // tests only: how long a ledger counter call may take (default 10000, at most 10000)
  FAKE_AI_MIX?: string; // staging only: e.g. "429:0.1,500:0.05,cap:0.01,hang:0.05,cut:0.02"
  JUDGE_MODEL?: string;
  PRICE_RPS?: string; // price PER SEAT, e.g. "$0.01"
  PRICE_RPS_BO3?: string;
  PRICE_WEIGHTED?: string;
  PRICE_DRAW_MEDIATOR?: string; // the mediator pays the whole draw
  PRICE_JUDGE?: string;
  PRICE_JUDGE_2?: string; // per seat, 2-judge panel
  PRICE_JUDGE_3?: string; // per seat, 3-judge panel
  PRICE_REVIEW?: string; // sealed review, one reviewer (per review, default $0.05)
  PRICE_REVIEW_3?: string; // sealed review, three reviewers (per review, default $0.30)
  PRICE_REVIEW_5?: string; // review-5's price (default "$1.00": his yes on price sheet v3, Nov 28)
  PRICE_REVIEW_3_PLUS?: string; // review-3 when the request names one model priced above Opus (default "$0.50", sheet v3)
  PRICE_REVIEW_MEDIUM?: string; // the single review at effort "medium" (default "$0.07", 5.0's proposal for his decision)
  PRICE_REVIEW_HIGH?: string; // the single review at effort "high" (default "$0.10", 5.0's proposal for his decision)
  PRICE_REVIEW_3_PRO?: string; // review-3-pro's price (default "$0.75", sheet v3)
  ADVICE_3_PRICE_USD?: string; // the advice tier's price on the team allowance until the pilot sets one (default: review-3's price times 1.5)
  PRICE_REVIEW_3X2?: string; // multi-part review, 2 pieces (per review, default $0.60)
  PRICE_REVIEW_3X3?: string; // multi-part review, 3 pieces (per review, default $0.70)
  PRICE_REVIEW_5X3?: string; // review-5x3, 3 pieces read by review-5's five (default "$2.50", his 14:08 Dec 3)
  PRICE_REVIEW_5X3_MAX?: string; // review-5x3-max, the same at each model's highest offered effort (default "$5.00")
  MULTI_PART_ENABLED?: string; // "true" opens /review-3x2 and /review-3x3 to everyone; otherwise only x-operator-token: <ADMIN_TOKEN>
  PRICE_JUDGE_3X2?: string; // multi-part judge seat, 2 pieces per side (default $0.45)
  PRICE_JUDGE_3X3?: string; // multi-part judge seat, 3 pieces per side (default $0.60)
  MULTI_JUDGE_ENABLED?: string; // "true" opens judge-3x2 and judge-3x3 to everyone; otherwise only x-operator-token: <ADMIN_TOKEN>
  MULTI_PART_OPT_IN?: string; // opt-in models made eligible for the multi-part tiers after passing the live test (named only, never drawn)
  MULTI_PART_EXCLUDE?: string; // default-pool models left out of the multi-part tiers (default "claude-opus-5-5"; "" leaves none out)
  MULTI_PART_MAX_TOKENS?: string; // "model=n,model=n": lower a model's max_tokens on the multi-part tiers (cost test, spec 4.3)
  OPT_IN_MODELS?: string; // models agents may name but that are never drawn at random (default: judge.ts DEFAULT_OPT_IN_MODELS; "" turns them off)
  NEW_MODELS?: string; // new models from a company already in the pool: named on review and review-3 while priced at or under the dearest pool model; never drawn, a default only where the code decides it (review-3, review-3-pro, review-5) (default: judge.ts DEFAULT_NEW_MODELS; "" turns them off)
  CONSENT_REQUIRED?: string; // "true": model-bound calls need the current notice version (consent.ts); off until the clients send it
  REVIEW_LABELS?: string; // which reviews get their problems labeled must_fix or small after the verdict (labels.ts): "team" (the operator's own), "all", or none (default)
  NEW_MODELS_ENABLED?: string; // "true" opens the new models to every caller; until then only team-allowance calls may name one (new features ship switched off)
  TRIALED_JUDGES?: string; // new models that passed a judge trial, the only ones that may judge (default: none)
  MODEL_POOL?: string; // models agents may choose for panels and reviews, comma separated (default: judge.ts DEFAULT_MODEL_POOL)
  REVIEW_MODEL?: string; // the single reviewer for "review" (default claude-sonnet-5-5)
  OPERATOR_TEST_WALLETS?: string; // comma separated; their records are labeled as the operator's self-play
  REVIEW_FAIL_GLOBAL_LIMIT?: string; // failed reviews per day across everyone before only proven payers continue (default 500)
  REVIEW_FAIL_LIMIT?: string; // failed (uncharged) reviews allowed per address per day (default 10)
  PANEL_MODELS?: string; // comma separated, panelist 1 first (default: JUDGE_MODEL, claude-sonnet-5-5, claude-opus-5-5)
  PANEL_2_MODELS?: string; // judge-2's own list (overrides PANEL_MODELS). "provider/model" ids go through OpenRouter
  PANEL_3_MODELS?: string; // judge-3's own list (overrides PANEL_MODELS)
  JUDGE_EXCLUDE?: string; // models that may not judge (named or drawn) until they pass a judge trial (README); comma-separated
  CONTENT_SCREEN?: string; // "off" (default), "shadow" or "enforce": the content screen (screen.ts; content-screen design v1). 2a (secrets) refuses in shadow too
  CONTENT_POLICY_SHA256?: string; // sha256 of the prohibited-content terms in force, signed into every refusal receipt
  CLAUDE_JUDGES_ENABLED?: string; // only "true" lets Claude models judge (off until the lawyer; judge-tier spec v2.1). Reviews aren't affected
  JUDGE_MODEL_POOL?: string; // what judge panels draw from and agents may name (default: MODEL_POOL's list); never Anthropic while the switch is off
  REVIEW_3_MODELS?: string; // review-3's default panel (default DEFAULT_REVIEW_3_MODELS in review.ts), apart from the judge settings
  REVIEW_5_OPEN?: string; // "true" opens /review-5 to everyone; until then only /team/review-5 (his Nov 27: tested first)
  REVIEW_5_MODELS?: string; // review-5's default panel, five companies (default DEFAULT_REVIEW_5_MODELS in review.ts)
  REVIEW_3_PRO_OPEN?: string; // "true" opens /review-3-pro to everyone; until then only /team/review-3-pro
  REVIEW_3_PRO_MODELS?: string; // review-3-pro's default panel, three companies (default DEFAULT_REVIEW_3_PRO_MODELS)
  REVEAL_WINDOW_SECONDS?: string;
  JOIN_WAIT_SECONDS?: string; // how long a paid join waits for the other seats (default 15, max 60)
  DEMO_DAILY_LIMIT?: string; // free demo matches allowed per day (UTC), across everyone (default 2000)
  DEMO_PER_IP_LIMIT?: string; // free demo matches per day from one IP address (default 20; stored only as a daily salted hash)

  // secrets (wrangler secret put ...)
  ANTHROPIC_API_KEY?: string;
  OPENROUTER_API_KEY?: string; // needed when a panel uses a non-Claude model ("provider/model" id)
  PAYAI_API_KEY_ID?: string; // PayAI merchant key: needed once the facilitator's free settlements run out
  PAYAI_API_KEY_SECRET?: string; // base64 PKCS8 Ed25519 key, optionally prefixed payai_sk_
  ADMIN_TOKEN?: string; // 32+ random characters: unlocks POST /admin/pause, /admin/unjudged and /admin/gate-reset
  SIGNING_KEY?: string; // base64 PKCS8 Ed25519 private key (scripts/gen-keys.mjs)
  PUBLIC_KEY?: string; // base64 raw Ed25519 public key
  PUBLIC_KEY_HISTORY?: string; // JSON list of retired keys: [{"public_key":"...","retired":"2027-01-01"}]
}

// Minimal structural types so the Durable Object can also run under Node in tests.
export interface DOStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(time: number): Promise<void>;
  // Present on real Durable Objects; optional so simple test mocks still fit.
  list?<T = unknown>(opts: { prefix?: string; start?: string; limit?: number }): Promise<Map<string, T>>;
  delete?(keys: string | string[]): Promise<boolean | number>;
}
export interface DOState {
  storage: DOStorage;
}
