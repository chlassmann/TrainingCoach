// @ts-check
'use strict';

// P2-7: no client polling loop without a cap, backoff or stop condition. The review found unbounded loops; today every loop is
// bounded — this static gate pins the guards so a refactor cannot silently reintroduce an unbounded poll.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const CLIENT = path.join(__dirname, '../client');
/** @param {string} file @returns {string} */
const read = (file) => fs.readFileSync(path.join(CLIENT, file), 'utf8');

{
  const runner = read('runner.js');
  assert.ok(/polls >= 20/.test(runner), 'revTick (post_review job) caps at 20 polls');
  assert.ok(/maxPolls == null \? 60 : opt\.maxPolls|opt\.maxPolls == null \? 60/.test(runner) || /maxPolls[^;]*60/.test(runner), 'fuRun (follow-up job) caps at maxPolls 60');
  assert.ok(/tries\+\+ >= 10/.test(runner), 'assess job poll caps at 10 tries');
  assert.ok(/fuHandle = [^;]*setInterval\(fuTick, 15000\)/.test(runner), 'the fu retry interval is a fixed 15 s local tick (no network when nothing is due)');
}

{
  const screens = read('screens.js');
  assert.ok(/tries\+\+ < 60/.test(screens), 'the research_run poll caps at 60 x 5 s');
}

{
  const health = read('health_sync.js');
  assert.ok(/doc\.hidden\) return/.test(health), 'the health-sync timer makes no server calls while the tab is hidden');
  assert.ok(/clearInterval/.test(health), 'the health-sync timer is stoppable');
}

{
  const debug = read('debug.js');
  assert.ok(/if \(enabled\) \{ poll\(false\); return; \}/.test(debug), 'the debug poll only fires while enabled');
  assert.ok(/doc && doc\.hidden\) return/.test(debug), 'the debug timer makes no server calls while the tab is hidden');
  assert.ok(/retryStep = Math\.min\(retryStep \* 2, 12\)/.test(debug), 'a failed settings read is retried with backoff (max every 60 s)');
}

{
  const shot = read('shot.js');
  assert.ok(/for \(var n = 0; n < maxPolls; n\+\+\)/.test(shot), 'the screenshot job poll respects maxPolls');
}

console.log('client_poll_caps_test: ok');
