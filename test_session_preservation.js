'use strict';
// Structural checks of the safety-critical paths; not a real restart test.
const assert = require('assert');
const fs = require('fs');
const index = fs.readFileSync(require.resolve('./index.js'), 'utf8');
const msm = fs.readFileSync(require.resolve('./bots/MultiSocketManager.js'), 'utf8');
const boot = index.slice(index.indexOf('const _noRestore = '), index.indexOf('  if (_forcedBoot.length)', index.indexOf('const _noRestore = ')));
assert.match(boot, /automatic backup restore disabled; existing backups preserved/);
assert(!/rmSync|unlinkSync|delete\s/.test(boot), 'boot no-restore branch must not remove backups');
assert(!index.includes('delete dbNow.authBackups'), 'best-effort backup migration must not delete DB copy');
const begin = msm.indexOf('// Stop retrying a suspected logout');
assert(begin >= 0);
const end = msm.indexOf("} else if (connection === 'open')", begin);
assert(end > begin);
const branch = msm.slice(begin, end);
assert(!/_authWipe|rmSync|unlinkSync|delete db\.|saveDatabase/.test(branch), 'logout branch must preserve auth and DB');
assert.match(branch, /_loggedOut\.add\(personalityKey\)/);
console.log('PASS static startup backup preservation and automatic logout session-retention guards');
