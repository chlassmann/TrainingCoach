# p7-server-chain report
Status: done. 3 PRs, stacked (merge in order, retarget to main): #117 proposal_decide (P7-4), #118 pref_save + api_listPreferences (P7-5), P7-6 note (base = #118 branch).
Files: api_core.js, api_ops_core.js, Api.gs, Api_proposals.gs (decide lock split), new tests proposal_decide/pref_save/note_op, registry + server_core + german_output fixtures, inventory doc §6.
Rev design: `rev` = Preferences.Rev column (empty = 0), returned by api_listPreferences as `rev`; client sends it as `baseRev` on update, omits it on create. p7-pref-form was told.
pref_save keys: Rule_ID(update), Priority, Scope_Type, Scope_Value, Rule_Type, Rule_Json, Text_DE, Active, Supersedes(create), baseRev. Update = full replace of editable columns.
Tests: node --check, tsc, eslint, node tests/run_all.js all green per PR; fresh-context review per PR (pref_save crash-retry finding fixed with tests).
NOT verified: running Apps Script deployment (real lock inside batchWrite, Sheets semantics), no live click-through.
Open: opIds for pref_save must be <=55 chars of [A-Za-z0-9_.:-]; ChatLog Msg_ID prefix CL_ shares namespace with NL rows (practically no collision).
