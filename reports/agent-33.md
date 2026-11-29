# agent-33 (MIG-33 safety gate in code)
Status: done in code; device flow NOT verified.
Files: webapp/client/safety.js (TcSafety), webapp/tests/client_safety.js. No tests/golden/safety_*.json: run_goldens.js only reads golden/hand_written and dispatch.js (not mine), so branch goldens are table-driven in client_safety.js (26 cases: ok, C/3 readiness, needs_answers, 5 red flags, 6 MSK signs, pain-free, misclick, keywords, op payload vs validateOp).
Tests: node tests/client_safety.js passes; eslint + tsc clean for my files (npm run check fails only in client/shot.js, not mine).
package.json: append ` && node tests/client_safety.js` to the "test" script.
Untested on device: whole DOM flow (chips, questions, confirm dialogs, restore) and the manual "!" run on the phone (user gate). Hook onNoWarning(cb) only fires on pain_free_variants; no LLM called.
Open: (1) no server op type for SafetyEvents/Gate_State (D64 override logging, "resolved"): events go to onEvent(cb) only, readiness op carries flag=true. (2) Keywords read from bootstrap().config.safety_keywords (shape assumed). (3) Index.html must call TcSafety.init and may read TcSafety.getState() to gate "Start" (blocked/noProgression/painMode); pain mode is local only until server support. (4) Misclick/clear use window.confirm.
