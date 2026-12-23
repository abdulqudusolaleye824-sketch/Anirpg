const assert = require('assert');
const command = require('./commands/rpg/upgrade');
async function invoke(player, args) {
  let response, saves = 0;
  const sock = { sendMessage: async (_chat, content) => { response = content.text; } };
  await command.execute(sock, { key: { remoteJid: 'test' } }, args, () => ({ users: { test: player } }), () => saves++, 'test');
  return { response, saves };
}
function player(points = 5000000) {
  return { name: 'Test', level: 1, gold: 200000, upgradePoints: points, stats: { hp: 100, maxHp: 100, atk: 10, def: 5, maxEnergy: 100, energy: 100 } };
}
(async () => {
  for (const amount of ['0', '-1', '1000001', '1.5', '1e3', '100xyz', 'NaN', '999999999999999999999999999']) {
    const p = player(); const before = JSON.stringify(p); const r = await invoke(p, ['allocate','atk',amount]);
    assert.match(r.response, /whole number between 1 and 1,000,000/); assert.equal(r.saves, 0); assert.equal(JSON.stringify(p), before);
  }
  for (const [action, amount, expected] of [['allocate',undefined,1],['add','100',100],['invest','1000000',1000000]]) {
    const p=player(), args=[action,'atk']; if(amount !== undefined) args.push(amount);
    const r=await invoke(p,args); assert.match(r.response,/STAT ALLOCATED/); assert.equal(r.saves,1);
    assert.equal(p.upgradePoints,5000000-expected); assert.equal(p.statAllocations.atk,expected);
  }
  const p=player(); let r=await invoke(p,['allocate','lifesteal','1000000']);
  assert.match(r.response,/STAT ALLOCATED/); assert.equal(p.upgradePoints,1000000); assert.equal(p.statAllocations.lifesteal,1000000);
  r=await invoke(p,['reset']); assert.match(r.response,/STATS RESET/); assert.equal(p.upgradePoints,5000000); assert.equal(p.statAllocations.lifesteal,0);
  const q=player(999999); r=await invoke(q,['allocate','atk','1000000']);
  assert.match(r.response,/Not enough Upgrade Points/); assert.equal(q.upgradePoints,999999); assert.equal(q.statAllocations.atk,0);
  console.log('PASS upgrade amount boundaries, aliases, defaults, cost, reset, and insufficient balance');
})().catch(e => { console.error(e); process.exitCode = 1; });
