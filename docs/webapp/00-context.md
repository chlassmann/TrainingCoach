# Context brief: Training Coach web app (replaces the PC/Claude-Code architecture)

Date: 08.11.2026. Read this first; every design section builds on it.

## Goal
One mobile-first web app for a single user (the owner) to: track body data (weekly package: morning
weights, circumferences, Ã kcal/protein), maintain training preferences (training days, gym/equipment,
time budget, readiness, exercise preferences â everything in `data/preferences.md`, `data/profile.md`),
and **execute the gym-floor session** (plan â set-by-set logging â weight adjustment / baseline on new
device). The AI coach replaces the PC part: consolidation, validation, weekly review, research, plan
horizon update, recommendations â running fully from the phone.

## Fixed constraints (user decisions)
1. LLM access via a **self-hosted LiteLLM proxy with public HTTPS URL** (OpenAI-compatible
   `/chat/completions`, tool calls). Key in Apps Script Script Properties.
2. Data in **Google Sheets**; files (exports, research notes, archives, body-data screenshots per D32; no physique photos, D30) on **Google Drive**.
3. Code runs as **Google Apps Script** bound to / alongside the sheet.
4. Frontend = **Apps Script Web App** (HtmlService); structured forms wherever reasonable, free text/LLM chat only where it adds value.
5. **Single user only** (web app executes as owner, access "only myself").
6. Connectivity: **online-first**, saves and updates asap (weight adaptation, baseline on new device
   must come back fast), plus **pre-load at session start + local write queue** (localStorage/IndexedDB)
   to bridge poor reception, with idempotent client IDs for dedup.
7. Deliverable this round: **design package + migration plan**, no implementation code.
8. Example app to learn from: `docs/attachments/Code.gs` (V7.20.1, ~3,900 lines) and
   `docs/attachments/Trainingstagebuch _ Clean V5.xlsx`. Its "coach sheet sync" (ORIGINAL_SYNC_V77) is
   **not** needed: the coach is an AI agent. Its UI HTML (`UiAssets.gs`) was not provided.
   Useful patterns there: `doGet` view routing (`?view=`), HEADERS objects per tab, `upsertV5_`,
   `withLockV5_`, formula-injection guard `safeTextV5_`, Google Forms for daily check-in, data-quality tab.

## Available models in the LiteLLM package (34)
- Anthropic: claude-sonnet-4.6, claude-fable-5.1, claude-haiku-4.5, claude-sonnet-4.5, claude-opus-4.6,
  claude-opus-5, claude-sonnet-5.5, claude-opus-5.5, claude-opus-4.7, claude-haiku-5.5, claude-sonnet-5,
  claude-fable-5, claude-opus-4.8
- Mistral: mistral-small-2503, mistral-large-3, mistral-medium-2505
- OpenAI: gpt-5.1-codex-mini, gpt-6-astra, gpt-5.4, gpt-5.4-mini, gpt-5.4-nano, text-embedding-3-small,
  o4-mini, gpt-6.1-sol, gpt-4o-mini, gpt-5.1-codex-max, gpt-5.4-pro, text-embedding-3-large,
  gpt-5.3-codex, gpt-audio-1.5, gpt-4.1-nano, gpt-6-luna, gpt-5.6-luna, gpt-5-nano
- No native web-search model listed â research needs LiteLLM web-search integration or a search API
  (Brave/Tavily) as a tool. Open decision.

## Domain rules (source of truth today; must be carried over)
- `CLAUDE.md` (coaching principles 1â7, split Fr/Sa/So/Mo/Mi, week FriâThu, time caps MoâFr 60 / SaâSo 75
  min, fractional volume 12â16 (10â20), session cap ~11, top-set structure on anchors, double
  progression, readiness code A/B/C Ã 1/2/3 + `!` safety gate, deload decided by user, gym-specific
  machine loads but dumbbell/barbell loads gym-independent, no cardio/warm-up/Hyrox).
- `data/muscle_map.md`, `data/exercise_map.csv` (volume counting), `data/preferences.md` (user rules,
  highest priority), `data/plan_horizon.md`, `data/current_cycle.md`, `data/profile.md`.
- `tools/training_tools.py` (validate, append+dedup, volume, last --gym, bodycheck, unmapped) â the
  deterministic logic that must be ported to Apps Script (deterministic, not LLM).
- `.claude/skills/*` (daily-plan, log-workout, weekly-review, deload-check, sync-inbox) â current workflows.
- `docs/gym-floor-chat-addendum.md` â current mobile chat behaviour.
- "Known pitfalls" in CLAUDE.md â every one must be addressed by the new design.

## Apps Script realities to design around
Web app server calls ~1â3 s each; UrlFetchApp to LLM adds seconds; 6-min execution cap; 30 simultaneous
executions; LockService for sheet writes; triggers (time-driven) for background jobs; daily UrlFetch
quotas; HtmlService iframe sandbox (no service worker â no real PWA offline; localStorage works).
