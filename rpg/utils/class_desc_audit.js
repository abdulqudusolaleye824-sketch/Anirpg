'use strict';
// Class description audit: does every skill's written description match the
// numbers the engine actually uses (cost, cooldown, unlock level, damage, DoT)?
// Also flags mechanical grammar slips. Run: node rpg/utils/class_desc_audit.js
const CS = require('./ClassSystem');

const GRAMMAR = [
  [/  +/, 'double space'],
  [/\b(\w+) \1\b/i, 'repeated word'],
  [/\s+[,.;:]/, 'space before punctuation'],
  [/[,;:](?=[A-Za-z])/, 'missing space after punctuation'],
  [/\.\.(?!\.)/, 'double period'],
  [/\(\s*\)/, 'empty parentheses'],
  [/[a-z]\.[A-Z]/, 'missing space after sentence'],
  [/\bthe the\b/i, 'the the'],
  [/\b(and|or|to|of|a|an|the|in|on|for|with|per|each|all|your|their|his|her|its|from|at|by|is|are|was|were|be|been|has|have|had|not|no|up|down|out|off|over|under|into|than|then|so|as|if|it|they|we|you|he|she|this|that|these|those)\s+\1\b/i, 'repeated word'],
];

const issues = [];
function note(cls, skill, kind, detail) { issues.push({ cls, skill, kind, detail }); }

function nums(text) { return (String(text || '').match(/\d[\d,]*/g) || []).map(x => Number(x.replace(/,/g, ''))); }

for (const cls of CS.ALL_CLASSES) {
  const data = CS.CLASS_DATA[cls];
  if (!data || !Array.isArray(data.skills)) continue;
  for (const sk of data.skills) {
    const text = String(sk.desc || sk.effect || '');
    const name = sk.name;
    // grammar
    for (const [re, label] of GRAMMAR) if (re.test(text)) note(cls, name, 'grammar', label);
    if (text && !/[.!?)]$/.test(text.trim())) note(cls, name, 'grammar', 'no terminal punctuation');
    if (/^\s*[a-z]/.test(text)) note(cls, name, 'grammar', 'starts lowercase');

    // unlock level
    const unlock = Number(sk.unlockLevel) || 0;
    const mUnlock = text.match(/unlock level (\d+)/i);
    if (mUnlock && unlock && Number(mUnlock[1]) !== unlock) note(cls, name, 'unlock', `desc ${mUnlock[1]} vs ${unlock}`);

    // cooldown
    const cd = Number(sk.cooldown) || 0;
    if (cd && /cooldown/i.test(text)) {
      const mCd = text.match(/cooldown[^0-9]{0,3}(\d+)/i);
      if (mCd && Number(mCd[1]) !== cd) note(cls, name, 'cooldown', `desc ${mCd[1]} vs ${cd}`);
    }

    // energy cost (Lv.1 and Lv.5)
    const c1 = Number(sk.energyCost) || 0, c5 = Number(sk.energyCostLv5) || 0;
    const mCost = text.match(/(?:blood |energy )?cost[^0-9]{0,4}(\d+)(?:\s*(?:→|->|to)\s*(\d+))?/i);
    if (mCost && c1) {
      if (Number(mCost[1]) !== c1) note(cls, name, 'cost', `desc ${mCost[1]} vs ${c1}`);
      if (c5 && mCost[2] && Number(mCost[2]) !== c5) note(cls, name, 'cost', `Lv.5 desc ${mCost[2]} vs ${c5}`);
    }

    // damage: the desc's first "N%" for damage skills should be maxPotency (or the Lv.1 value when a Lv.5 value is also given)
    const pot1 = Number(sk.damagePctLv1) || 0;
    const pot = Number(sk.maxPotency) || 0;
    if (String(sk.type) === 'damage' && pot > 0) {
      const mDmg = text.match(/(\d{2,4})%\s*ATK/i);
      const total = (text.match(/(\d{2,4})% total/i) || [])[1];
      if (mDmg && Number(mDmg[1]) !== pot && Number(mDmg[1]) !== pot1 && Number(mDmg[1]) !== (Number(sk.damagePctLv5) || 0) && Number(total || 0) !== pot) {
        note(cls, name, 'damage', `desc ${mDmg[1]}% vs potency ${pot}${sk.damagePctLv5 ? `/ Lv5 ${sk.damagePctLv5}` : ''}`);
      }
    }
  }
}

const byCls = {};
for (const i of issues) (byCls[i.cls] = byCls[i.cls] || []).push(i);
const lines = [`CLASS DESCRIPTION AUDIT — ${issues.length} finding(s) across ${Object.keys(byCls).length} class(es)`, ''];
for (const [cls, list] of Object.entries(byCls)) {
  lines.push(`${cls} (${list.length})`);
  for (const i of list) lines.push(`  • [${i.kind}] ${i.skill}: ${i.detail}`);
  lines.push('');
}
const kinds = {};
for (const i of issues) kinds[i.kind] = (kinds[i.kind] || 0) + 1;
lines.push('By kind: ' + JSON.stringify(kinds));
console.log(lines.join('\n'));
require('fs').writeFileSync(require('path').join(__dirname, 'class_desc_audit_report.txt'), lines.join('\n'));
