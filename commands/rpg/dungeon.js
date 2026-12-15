// dungeon.js — Tower Dungeon System v2
// Party of 2-5 → form first → choose dungeon type → 20 floors
// Boss every 5 floors. Advance or leave after each boss.
// 8 dungeon types, all with unique themes/monsters.

const DungeonManager    = require('../../rpg/dungeons/DungeonManager');
const _effMax = (pl) => { try { return require('../../rpg/utils/GearSystem').effectiveMaxHp(pl); } catch (e) { return (pl && pl.stats && pl.stats.maxHp) || 100; } }; // Push #87: gear/title HP is real HP
const BP = require('../../rpg/utils/BattlePass');
let TitleSystem; try { TitleSystem = require('../../rpg/utils/TitleSystem'); } catch(e) {}
let DC; try { DC = require('../../rpg/utils/DailyChallenges'); } catch(e) {}
const DungeonPartyManager = require('../../rpg/dungeons/DungeonPartyManager');
const ImprovedCombat    = require('../../rpg/utils/ImprovedCombat');
let BuffManager; try { BuffManager = require('../../rpg/utils/BuffManager'); } catch(e) {}
const StatusEffectManager = require('../../rpg/utils/StatusEffectManager');

// Push #97 (BUG-007): an ailment that ticks a hunter to 0 HP kills them on the spot — before any strike,
// counter-hit or 1-HP safeguard can swallow the death. Returns the "succumbed" line (and clears statuses).
function _succumbLine(player) {
  if (!player || (player.stats?.hp ?? 1) > 0) return null;
  let ail = null; try { ail = (player.statusEffects || []).map(e => e.name || e.type).filter(Boolean)[0]; } catch (e) {}
  try { StatusEffectManager.clearAll(player); } catch (e) {}
  return `💀 *${player.name}* succumbed to ${ail ? `*${ail}*` : 'their ailments'}!`;
}
const UI = require('../../rpg/utils/UI');
function statusSummary(entity){ if(!entity||!entity.statusEffects||!entity.statusEffects.length) return null; const m={burn:'🔥 Burn -15 HP', poison:'☠️ Poison -10 HP', bleed:'🩸 Bleed -12 HP', stun:'💫 Stun skip', freeze:'❄️ Freeze skip + -3% HP', paralyze:'⚡ Paralyze 70% skip', weaken:'💔 Weaken -30% ATK', curse:'👁️ Curse -15% DEF', fear:'😱 Fear -20% ATK', enfeeble:'🐢 Enfeeble -30% DEF', trueslow:'🐌 Slow -35% SPD', silence:'🤐 Silence', blind:'🌫️ Blind -50% ACC'}; return entity.statusEffects.map(s=>{ const k=(s.type||'').toLowerCase(); const desc=m[k]||k; const dur=s.duration||s.turns||'?'; return `${desc} (${dur}t)`; }).join(' | '); }
const BarSystem         = require('../../rpg/utils/BarSystem');
const LevelUpManager    = require('../../rpg/utils/LevelUpManager');
const ArtifactSystem    = require('../../rpg/utils/ArtifactSystem');
const PetManager        = require('../../rpg/utils/PetManager');
const AchievementManager = require('../../rpg/utils/AchievementManager');
const StatAllocationSystem = require('../../rpg/utils/StatAllocationSystem');
const SeasonManager = require('../../rpg/utils/SeasonManager');
const GuildWar = require('./guildwar');
const SkillDescriptions = require('../../rpg/utils/SkillDescriptions');
const { getPartyBonuses, formatBonusSummary } = require('../../rpg/utils/PartyRoleSystem');
const { tickDurability } = require('../../rpg/utils/GearSystem');

// ── Gate integration ──────────────────────────────────────────────────────────
const GateKeyManager = require('../../rpg/dungeons/GateKeyManager');
const { awardXP }    = require('../../rpg/utils/SilentXP');
const { GATE_RANKS } = require('../../rpg/dungeons/GateManager');

// ─── HELPERS ───────────────────────────────────────────────────
const SerfManager = require('../../rpg/utils/SerfManager');

async function notifyAchievements(sock, playerId, player, achievements) {
  if (!achievements?.length) return;
  const n = AchievementManager.buildNotification(achievements, player);
  if (n) {
    const targetJid = playerId.includes('@') ? playerId : `${playerId}@s.whatsapp.net`;
    try { await sock.sendMessage(targetJid, { text: n }); } catch(e) {}
  }
}
async function notifyQuestUpdates(sock, playerId, updates) {
  if (!updates?.length) return;
  const FRAME = UI.FREE_BAR; // neutral DM (no player ref here)
  const completed = updates.filter(u => u.type === 'completed');
  for (const u of completed) {
    const targetJid = playerId.includes('@') ? playerId : `${playerId}@s.whatsapp.net`;
    try {
      await sock.sendMessage(targetJid, {
        text: `${FRAME}\n🎯 QUEST COMPLETED!\n${FRAME}\n✅ *${u.questName}*\n\n💡 Use */quest complete ${u.questId}* to claim rewards!\n${FRAME}`
      });
    } catch(e) {}
  }
}

// ─── MONSTER DIALOGUE ──────────────────────────────────────────
const MONSTER_DIALOGUE = {
  default: ['*growls menacingly*', '*attacks!*', '*snarls*'],
  Goblin: ['Grrr! Human flesh!', 'Me smash you!', 'Shinies! Give shinies!'],
  Wolf: ['*GROWL*', 'AWOOOO!', '*snarls and bares fangs*'],
  Skeleton: ['*rattle* *rattle*', 'Your bones will join mine!', 'Join us in death...'],
  Slime: ['*blob* *blob*', 'Squish squish!', '*jiggles menacingly*'],
  Dragon: ['INSIGNIFICANT MORTAL!', 'I will turn you to ASH!', 'You DARE?!'],
  Demon: ['Your suffering delights me!', 'I will feast on your despair!', 'This realm is MINE!'],
};
function getDialogue(name) {
  const k = Object.keys(MONSTER_DIALOGUE).find(k => name.includes(k));
  const pool = k ? MONSTER_DIALOGUE[k] : MONSTER_DIALOGUE.default;
  return pool[Math.floor(Math.random() * pool.length)];
}

// ─── MONSTER AI ────────────────────────────────────────────────
function executeMonsterAI(monster, player, ctx = null) {
  // Push #88: healer aggro — a boss / high-severity monster may swing at the
  // party's healer instead (ctx = { dungeon, db }).
  let aggroNote = '';
  try {
    const ag = ctx && ctx.dungeon && ctx.dungeon.healerAggro;
    if (ag && ag.turns > 0 && ctx.db && ag.id && ag.id !== player.jid && ag.id !== ctx.senderJid) {
      ag.turns -= 1;
      const strong = monster.isBoss || (monster.severity || 1) >= 2;
      const healer = ctx.db.users && ctx.db.users[ag.id];
      let _isHealerCls = false; try { _isHealerCls = /^healer$/i.test(String(require('../../rpg/utils/ClassPower').baseClassName(healer) || '')); } catch (e) {}
      if (!_isHealerCls) { delete ctx.dungeon.healerAggro; }
      else if (strong && healer && (healer.stats?.hp ?? 0) > 0 && Math.random() < (monster.isBoss ? 0.7 : 0.5)) {
        const out = executeMonsterAI(monster, healer, null);
        return `\n🎯 *AGGRO!* ${monster.name} ignores you and lunges at the healer *${healer.name}*!` + out;
      }
      if (ag.turns <= 0) delete ctx.dungeon.healerAggro;
    }
  } catch (e) {}
  const mPro = UI.isPro(player);
  const FRAME = mPro ? UI.PRO_BAR : UI.FREE_BAR;
  const useSkill = Math.random() < 0.75 && monster.abilities?.length > 0;
  // Push #96h-l: a support move (Regenerate / Harden …) is FREE — heal/buff lines first, no damage, then the real attack.
  const _MSFXd = require('../../rpg/utils/MonsterSkillFX');
  const _pickD = useSkill ? _MSFXd.pickMoves(monster.abilities, null) : { support: null, attack: null };
  const ability  = _pickD.attack;
  const abilityName = ability ? (typeof ability === 'string' ? ability : ability.name) : null;
  let _supportTxt = '';
  if (_pickD.support) { try { const _ss = _MSFXd.supportStep(monster, player, _pickD.support); _supportTxt = _ss.blocks.join('\n') + '\n'; } catch (e) {} }
  const line     = getDialogue(monster.name);
  // Push #95: abilities do what they say — multiplier, pierce, drain, buff, status.
  const MSFX = require('../../rpg/utils/MonsterSkillFX');
  const _contract = ability ? MSFX.resolve(ability) : null;
  const _UCm = require('../../rpg/utils/UnifiedCombat');

  let atkMult = _contract ? (_contract.mult || 1.5) : 1.0;
  let _mAtk = monster.stats.atk;
  try { _mAtk = Math.floor(_mAtk * (1 + _UCm.tempBuffPct(monster, 'atk') / 100)); } catch (e) {} // Push #95: monster buffs/domains are real
  const baseDmg  = Math.floor(_mAtk * atkMult);
  let _gearDef0 = 0, _gearSpd0 = 0;
  try { const _gb = require('../../rpg/utils/GearSystem').getEquippedBonuses(player); _gearDef0 = _gb.def || 0; _gearSpd0 = _gb.speed || 0; } catch (e) {}
  let _titleDef0 = 0; try { _titleDef0 = require('../../rpg/utils/TitleSystem').getEquippedBoost(player).def || 0; } catch (e) {}
  let _defTot = ((player.stats.def || 0) + _gearDef0 + _titleDef0 + (player.weapon?.defense || 0));
  try { const _pmD=require('../../rpg/utils/ClassPower').passiveMultipliers(player); _defTot=Math.floor(_defTot*(1+(_pmD.def||0)/100)*((_pmD.formDef)||1)); } catch(e) {}
  try { _defTot = Math.floor(_defTot * (1 + _UCm.tempBuffPct(player, 'def') / 100)); } catch (e) {} // Push #95: hunter DEF buffs/debuffs count
  if (_contract && _contract.pierce) _defTot = Math.floor(_defTot * (1 - _contract.pierce / 100));
  const defReduc = Math.floor(_defTot * 0.4); // Push #89: title + weapon count

  // Player dodge
  let _pSpeed=(player.stats.speed||100)+_gearSpd0; try { const _pmS=require('../../rpg/utils/ClassPower').passiveMultipliers(player); _pSpeed=Math.floor(_pSpeed*(1+(_pmS.speed||0)/100)*((_pmS.formSpeed)||1)); } catch(e) {}
  const speedDiff = _pSpeed - (monster.stats.speed || 80);
  const dodge     = Math.max(0, Math.min(0.30, speedDiff / 200));
  let _mAccMod = 1; try { _mAccMod = require('../../rpg/utils/StatusEffectManager').getStatModifiers(monster).accuracyMod; } catch (e) {}
  const _blindMiss = _mAccMod < 1 && Math.random() >= _mAccMod; // Push #96h-j: blind/fear cut the beast's accuracy by the status table
  if ((dodge > 0 && Math.random() < dodge) || _blindMiss) {
    return `\n${FRAME}\n🔄 ${monster.name.toUpperCase()}'S TURN${mPro ? ' 💎' : ''}\n${FRAME}\n${_supportTxt}${monster.emoji} ${monster.name} ${abilityName ? 'uses *' + abilityName + '*!' : 'attacks!'}\n💬 "${line}"\n${FRAME}\n${_blindMiss ? '🌫️ Blinded — the strike goes wide!' : '💨 *You dodged the attack!*'}\n❤️ Your HP: ${Math.max(0, player.stats.hp)}/${_effMax(player)}\n`;
  }

  // Push #96g: ratio mitigation — DEF/(DEF+monster ATK), capped 70% — so real armour matters against big hits.
  let finalDmg = Math.max(8, Math.floor(baseDmg * (1 - Math.min(0.70, _defTot / (_defTot + Math.max(1, _mAtk))))));
  // Push #88o: monsters can crit.
  let _mCrit = false;
  try { if (Math.random() * 100 < require('../../rpg/dungeons/GateRaid').monsterCritChance(monster)) { _mCrit = true; finalDmg = Math.floor(finalDmg * 1.5); } } catch (e) {}
  // Push #88: class passives — damage taken reduction, survive-lethal, regen, reflect.
  let _pm = null; try { _pm = require('../../rpg/utils/ClassPower').passiveMultipliers(player); } catch (e) {}
  if (_pm && _pm.dmgTaken) finalDmg = Math.max(1, Math.floor(finalDmg * (1 + _pm.dmgTaken / 100)));
  try { require('../../rpg/utils/JobSystem').noteStruck(player); } catch (e) {} // Push #96: Brawler counter window
  if (_pm && _pm.job && _pm.job.monsterDmgTaken) finalDmg = Math.max(1, Math.floor(finalDmg * (1 + _pm.job.monsterDmgTaken / 100))); // Push #95: Beast King
  try { finalDmg = Math.max(1, Math.floor(finalDmg * (1 + _UCm.tempBuffPct(player, 'damageTaken') / 100) * _UCm.weakenTakenMult(player))); } catch (e) {} // Push #95: damage-taken buffs/debuffs + WEAKEN
  // Saiyan Instant Step evades the next hit and returns a 200% ATK counter.
  let _instantLine='';
  try {
    const sh=player.tempBuffs&&player.tempBuffs.shield;
    if(sh&&sh.immune&&Number(player.saiyanCounterPct)>0) {
      delete player.tempBuffs.shield; const pct=Number(player.saiyanCounterPct)||200; delete player.saiyanCounterPct; delete player.saiyanCounterTurns;
      const pm=require('../../rpg/utils/ClassPower').passiveMultipliers(player);
      const counter=Math.floor((Number(player.stats.atk)||0)*pct/100*(1+(pm.atk||0)/100)*(pm.formAtk||1));
      monster.stats.hp=Math.max(0,(Number(monster.stats.hp)||0)-counter); finalDmg=0;
      _instantLine=`👺 Instant Step evaded the hit and countered ${monster.name} for ${counter} damage.`;
    }
  } catch(e) {}
  // Push #103b: class combat snippets (Warrior parry, decoys, elemental barrier, formation) then summons soak, then shields.
  let _absLine = _instantLine ? `\n${_instantLine}` : '';
  try { const _ih = require('../../rpg/utils/ClassSnippets').incomingHit(player, monster, finalDmg); if (_ih.lines.length) { finalDmg = Math.max(0, Math.floor(_ih.raw)); _absLine += '\n' + _ih.lines.join('\n'); } } catch (e) {}
  try { const SMk = require('../../rpg/utils/Summons'); if (finalDmg > 0) { const _sk = SMk.soak(player, finalDmg); if (_sk.lines.length) { finalDmg = _sk.dmg; _absLine += '\n' + _sk.lines.join('\n'); } } } catch (e) {}
  // Push #93/#94: Bone Wall / shields absorb before HP.
  try { const NX = require('../../rpg/utils/Necromancy'); const ab = NX.absorb(player, finalDmg); if (ab && ab.absorbed > 0) { finalDmg = ab.dmg; _absLine = `\n${NX.shieldLine(ab, player.name) || `🛡️ Shield absorbs *${ab.absorbed}*`}`; } } catch (e) {}
  player.stats.hp = Math.max(0, player.stats.hp - finalDmg);
  if(player.stats.hp<=0) { try { const ny=require('../../rpg/utils/SaiyanSystem').tryNeverYield(player,1); if(ny) _instantLine=`🧬 NEVER YIELD — survived at ${ny.hp} HP; ATK +50% for 2 turns`; } catch(e) {} }
  try { require('../../rpg/utils/ClassSnippets').noteHp(player); } catch (e) {}
  let passiveLines = '';
  if (_pm) {
    if (_pm.surviveLethal && player.stats.hp <= 0 && !player._undyingVigorUsed) { player.stats.hp = 1; player._undyingVigorUsed = true; passiveLines += `\n🛡️ *Undying will!* You survive at 1 HP.`; }
    if (_pm.reflect > 0 && monster.stats) { const r = Math.max(1, Math.floor(finalDmg * _pm.reflect / 100)); monster.stats.hp = Math.max(0, monster.stats.hp - r); passiveLines += `\n🔁 Reflected *${r}* damage back!`; }
    if (_pm.regenFlat > 0 && player.stats.hp > 0) { const b = player.stats.hp; player.stats.hp = Math.min(_effMax(player), b + _pm.regenFlat); if (player.stats.hp > b) passiveLines += `\n💞 Regenerated *${player.stats.hp - b}* HP.`; }
  }
  // Push #94: temp reflect buffs bounce part of the hit too.
  try { if (finalDmg > 0 && player.tempBuffs && player.tempBuffs.reflect && monster.stats) { const _rf = _UCm.reflectDamage(player, monster, finalDmg); if (_rf && _rf.back > 0) passiveLines += `\n${_rf.line}`; } } catch (e) {}
  // Push #95: the ability's real effects — drain / lifesteal / self-buff / status.
  let fxLines = '';
  if (ability && player.stats.hp > 0) {
    try { const fx = MSFX.apply(monster, player, ability, finalDmg); if (fx.lines.length) fxLines = '\n' + fx.lines.join('\n'); } catch (e) {}
  }

  let msg = `\n${FRAME}\n🔄 ${monster.name.toUpperCase()}'S TURN${mPro ? ' 💎' : ''}\n${FRAME}\n${_supportTxt}`;
  msg += `${monster.emoji} ${monster.name} ${abilityName ? 'uses *' + abilityName + '*!' : 'attacks!'}\n💬 "${line}"\n${FRAME}\n`;
  msg += `${_instantLine && !_absLine.includes(_instantLine) ? `\n${_instantLine}` : ''}${_mCrit ? '💥 *CRITICAL HIT!* ' : ''}💥 You take *${finalDmg}* damage!${_absLine}${passiveLines}${fxLines}\n❤️ Your HP: ${Math.max(0, player.stats.hp)}/${_effMax(player)}\n`;
  // Push #95: DOMAINS — bosses and B-rank+ monsters may expand theirs.
  try { const DS = require('../../rpg/utils/DomainSystem'); const arena = ctx && ctx.dungeon ? DS.arenaOf(ctx.dungeon) : null; if (arena) { const tl = DS.tick(arena); if (tl) msg += `\n${tl}\n`; const _cd = { boss: !!monster.isBoss, rank: monster.rank }; const dl = monster._domainArmedAt ? DS.monsterTry(arena, monster, [player], { ..._cd, armed: true }) : DS.monsterWarn(arena, monster, [player], _cd); if (dl) msg += `\n${dl}\n`; } } catch (e) {} // Push #103b: warns one turn, unfolds the next
  return msg;
}

// ─── FLOOR ADVANCE PROMPT ──────────────────────────────────────
function buildAdvancePrompt(dungeon, nextFloor, party) {
  const FRAME = UI.FREE_BAR; // legacy builder (no callers)
  const isBossNext = DungeonManager.isBossFloor(nextFloor);
  const aliveCount = party.members.length;
  let txt = `${FRAME}\n🏆 *FLOOR ${dungeon.currentFloor} CLEARED!*\n${FRAME}\n`;
  txt += `📊 Progress: Floor ${dungeon.currentFloor}/${dungeon.maxFloors}\n`;
  txt += `👥 Party alive: ${aliveCount}/${party.members.length}\n\n`;
  if (nextFloor > dungeon.maxFloors) {
    txt += `🏆 *DUNGEON COMPLETE!*\nUse /dungeon finish to claim rewards.\n`;
  } else {
    if (isBossNext) {
      txt += `⚠️ *NEXT: BOSS FLOOR ${nextFloor}!*\n💭 A powerful guardian awaits...\n💡 Tip: Use potions before the boss!\n\n`;
    } else {
      txt += `🔽 *Floor ${nextFloor} awaits...*\n`;
    }
    txt += `${FRAME}\n`;
    txt += `/dungeon advance — Press deeper\n`;
    txt += `/dungeon leave   — Exit & keep rewards\n`;
    txt += `${FRAME}`;
  }
  return txt;
}

// ─── MAIN MODULE ───────────────────────────────────────────────
// Push #88n: TURN LOCK for party dungeons. Commands now run in parallel per
// player, so two /attack (or /skill) calls can arrive together. Only one
// combat flow may play out per party at a time — the second player gets an
// immediate "their turn is still going" block instead of racing the state.
const TURN_LOCK_MS = 25 * 1000; // hard cap so a crashed flow can never wedge a party
const _turnLocks = new Map();   // partyId -> { holder, name, ts }
const TURN_SUBS = new Set(['attack', 'classcmd', 'item']);
function tryTurnLock(partyId, holder, name) {
  const cur = _turnLocks.get(partyId);
  if (cur && Date.now() - cur.ts < TURN_LOCK_MS) return { ok: false, holder: cur.holder, name: cur.name, self: cur.holder === holder };
  _turnLocks.set(partyId, { holder, name, ts: Date.now() });
  return { ok: true };
}
function releaseTurnLock(partyId, holder) { const cur = _turnLocks.get(partyId); if (cur && cur.holder === holder) _turnLocks.delete(partyId); }

const _tlsOf = (pl) => { let t = 0; try { for (const v of Object.values(pl.tempBuffs || {})) if (v && v.stat === 'lifesteal' && (v.duration || 0) > 0) t += Number(v.amount) || 0; } catch (e) {} return Math.min(100, t) / 100; }; // Fix (10-26): lifesteal buffs

module.exports = {
  name: 'dungeon',
  description: 'Tower Dungeon System — Party of 2-5, 20 floors, boss every 5 floors',
  tryTurnLock, releaseTurnLock, executeMonsterAI,

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const _sub0 = String(args[0] || '').toLowerCase();
    if (!TURN_SUBS.has(_sub0)) return this._execute(sock, msg, args, getDatabase, saveDatabase, sender);
    let party = null;
    try { party = DungeonPartyManager.getPartyByPlayer(sender); } catch (e) {}
    if (!party || party.status !== 'active' || !party.id) return this._execute(sock, msg, args, getDatabase, saveDatabase, sender);
    try { // Push #97: BOT LANES — the party dungeon is driven by the bot that opened it
      const _lc = require('../../rpg/utils/BotLane').check(party, { what: 'dungeon run' });
      if (_lc && _lc.error) return sock.sendMessage(msg.key.remoteJid, { text: _lc.error }, { quoted: msg });
      if (_lc && _lc.takeover) await sock.sendMessage(msg.key.remoteJid, { text: _lc.line });
    } catch (e) {} // solo dungeons: no shared turn
    const _db = getDatabase(); const _me = _db.users?.[sender];
    const lock = tryTurnLock(party.id, sender, (_me && _me.name) || sender.split('@')[0]);
    if (!lock.ok) {
      const cid = msg.key?.remoteJid; if (!cid) return;
      return sock.sendMessage(cid, {
        text: lock.self ? `⏳ *Your last move is still resolving!* Wait for it to finish before acting again.` : `⚔️ *${lock.name}'s turn is still playing out!* Wait for their move to finish, then strike.`,
        mentions: lock.self ? [] : [lock.holder],
      }, { quoted: msg });
    }
    try { return await this._execute(sock, msg, args, getDatabase, saveDatabase, sender); }
    finally { releaseTurnLock(party.id, sender); }
  },

  async _execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key?.remoteJid;
    if (!chatId) return;
    const db     = getDatabase();
    const player = db.users[sender];
    if (!player) return sock.sendMessage(chatId, { text: '❌ Register first! Use /register' }, { quoted: msg });
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    const sub = args[0]?.toLowerCase();
    // Push #96h-h: hunters on Jeju Island must /eventafk before dungeons.
    if (['party', 'start', 'join', 'create', 'solo', 'ready', 'advance', 'attack', 'boss', 'classcmd', 'item', 'enter', 'open'].includes(sub)) { try { const _eb = require('../../rpg/utils/EventSystem').blocksRaids(db, player); if (_eb) return sock.sendMessage(chatId, { text: _eb }, { quoted: msg }); } catch (e) {} }
    const OWNER_ID = '194592469209292@lid';
    const isOwner  = sender === OWNER_ID;

    // ── Dungeon GC redirect ────────────────────────────────────────────────────
    // If this is a gate-raid command and the GC is not a dungeon GC, redirect
    const gateRelatedSubs = ['gateraid', 'enter'];
    if (chatId.endsWith('@g.us') && gateRelatedSubs.includes(sub)) {
      const GKM = require('../../rpg/dungeons/GateKeyManager');
      if (!GKM.isDungeonGC(chatId)) {
        // Find the primary dungeon GC (first one registered)
        const allGCs = GKM.getAllDungeonGCs();
        const gcList = Object.values(allGCs);
        if (gcList.length > 0) {
          const primaryGC = gcList[0];
          return sock.sendMessage(chatId, {
            text: [
              `❌ *This is not a dungeon GC.*`,
              ``,
              `Gate raids must be started in a registered dungeon group.`,
              ``,
              `📌 Use this command in your dungeon GC instead.`,
              `Group ID: \`${primaryGC.chatId}\``,
            ].join('\n'),
          }, { quoted: msg });
        } else {
          return sock.sendMessage(chatId, {
            text: `❌ No dungeon GC is registered yet.\nAsk the owner to set one up with */set dungeon --true*`,
          }, { quoted: msg });
        }
      }
    }
    // ──────────────────────────────────────────────────────────────────────────

    // Dead players can only use items
    if (!isOwner && player.stats.hp <= 0 && !['item','help','status'].includes(sub)) {
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (party?.status === 'active') {
        return sock.sendMessage(chatId, { text: `💀 *You are dead!*\nUse */dungeon item revive* if you have a Revive Token.\nOr wait for the dungeon to end.` }, { quoted: msg });
      }
    }

    // ── HELP & DEFAULT DISPLAY ────────────────────────────────
    if (!sub || sub === 'help' || sub === 'solo') {
      return sock.sendMessage(chatId, { text: [
        ...(pro ? [UI.PRO_BAR, `🏰 *GATE RAID SYSTEM ACTIVE* 💎`, UI.PRO_BAR] : [`🏰 *GATE RAID SYSTEM ACTIVE*`, UI.FREE_BAR]),
        `🚫 */dungeon solo* has been removed in favor of the new Gate Raid flow!`,
        ``,
        `All dungeons and gate battles now use our code-driven gate raid flow:`,
        ``,
        `📋 *GATE RAID COMMANDS:*`,
        `⚔️ */party create <CODE>* — Form/Join a party for a gate raid`,
        `⚔️ */gateraid <CODE>*     — Enter the gate raid`,
        `🔑 */gate buy*            — Buy a gate when a gate spawns`,
        `🔑 */guild keys*          — The guild keyring (GM / Vice / Officers)`,
        ``,
        `💡 *How to play:*`,
        `1. Buy a gate in your group when one spawns using */gate buy*.`,
        `2. Check your Gate Code with */gate key list*.`,
        `3. Run */party create --<CODE>* in your dungeon GC to recruit party members.`,
        `4. Run */gateraid <CODE>* to enter the raid!`,
        ...(pro ? [FRAME] : [FRAME, UI.upsell()]),
      ].join('\n') }, { quoted: msg });
    }

    // ── TYPES ─────────────────────────────────────────────────
    if (sub === 'types' || sub === 'list') {
      const available = DungeonManager.getAvailableTypes(player.level);
      const all       = DungeonManager.getAllTypes();
      let txt = pro ? `${UI.PRO_BAR}\n🏰 *DUNGEON TYPES* 💎\n${UI.PRO_BAR}\nYour Level: ${player.level}\n${UI.PRO_BAR}\n\n` : `🏰 *DUNGEON TYPES*\n${UI.FREE_BAR}\nYour Level: ${player.level}\n${UI.FREE_BAR}\n\n`;
      all.forEach((d, i) => {
        const locked = d.minLevel > player.level ? `🔒 Lv${d.minLevel}+ required` : '✅ Available';
        txt += `${i+1}. ${d.emoji} *${d.name}*\n   ${locked}\n   💭 ${d.description}\n   🏆 20 Floors | Bosses F5/F10/F15/F20\n\n`;
      });
      txt += `${FRAME}\n💡 Form a party first: /dungeon party create\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO DELVER* — ${available.length}/${all.length} unlocked` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── PARTY COMMANDS ────────────────────────────────────────
    if (sub === 'party') {
      const partyAction = args[1]?.toLowerCase();

      if (partyAction === 'create') {
        return sock.sendMessage(chatId, {
          text: `🚫 */dungeon party create has been removed.*\n\nGate raids no longer use the old party system.\nUse a gate code instead:\n\n⚔️ /gateraid <CODE>  — auto-creates your raid\n   • Guild members → party raid\n   • Outsiders → instant solo raid\n\nGet a code by buying a gate (*/gate buy*).`,
        }, { quoted: msg });
      }

      if (partyAction === 'join') {
        const partyId = args[2];
        if (!partyId) return sock.sendMessage(chatId, { text: '❌ Usage: /dungeon party join [ID]' }, { quoted: msg });
        const result = DungeonPartyManager.joinParty(partyId, sender, player.name);
        if (!result.success) return sock.sendMessage(chatId, { text: `❌ ${result.message}` }, { quoted: msg });
        saveDatabase();
        const party = result.party || DungeonPartyManager.getPartyByPlayer(sender);
        return sock.sendMessage(chatId, { text: `✅ *${player.name}* joined party *${partyId}*!\n👥 Members: ${party.members.length}/5\n\nMark ready: /dungeon ready${(() => { try { const l = require('../../rpg/utils/SSRank').joinLine(player, 'party'); return l ? `\n\n${l}` : ''; } catch (e) { return ''; } })()}` }, { quoted: msg });
      }

      if (partyAction === 'leave') {
        const party = DungeonPartyManager.getPartyByPlayer(sender);
        if (!party) return sock.sendMessage(chatId, { text: '❌ Not in a party!' }, { quoted: msg });
        if (party.status === 'active') return sock.sendMessage(chatId, { text: '❌ Dungeon in progress!\nUse /dungeon flee to escape.' }, { quoted: msg });
        const result = DungeonPartyManager.leaveParty(party.id, sender);
        saveDatabase();
        return sock.sendMessage(chatId, { text: result.disbanded ? '🚪 Party disbanded.' : '🚪 You left the party.' }, { quoted: msg });
      }

      if (partyAction === 'info' || !partyAction) {
        const party = DungeonPartyManager.getPartyByPlayer(sender);
        if (!party) return sock.sendMessage(chatId, { text: '❌ Not in a party!' }, { quoted: msg });
        return sock.sendMessage(chatId, { text: DungeonPartyManager.formatPartyInfo(party) }, { quoted: msg });
      }

      return sock.sendMessage(chatId, { text: '❌ Usage: /dungeon party [create/join/leave/info]' }, { quoted: msg });
    }

    // ── READY ─────────────────────────────────────────────────
    if (sub === 'ready') {
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party) return sock.sendMessage(chatId, { text: '❌ Join a party first!\n/dungeon party create' }, { quoted: msg });
      DungeonPartyManager.setReady(party.id, sender, true);
      saveDatabase();
      const allReady = DungeonPartyManager.allReady(party.id);
      let txt = `✅ *${player.name}* is ready!\n\n`;
      party.members.forEach(m => { txt += `  ${m.ready ? '✅' : '⏳'} ${m.name}\n`; });
      if (allReady && party.members.length >= 2) txt += `\n🎉 *ALL READY!* Leader: /dungeon start\n/dungeon types to see options`;
      else if (party.members.length < 1)         txt += `\n✅ You can start solo or invite friends!`;
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── SHOP ─────────────────────────────────────────────────
    if (sub === 'shop') {
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party) return sock.sendMessage(chatId, { text: '❌ Join a party first!' }, { quoted: msg });
      if (party.status === 'active') return sock.sendMessage(chatId, { text: '❌ Cannot shop mid-dungeon!' }, { quoted: msg });

      const shopAction = args[1]?.toLowerCase();
      if (!shopAction) {
        return sock.sendMessage(chatId, { text: (pro ? `${UI.PRO_BAR}\n🛒 *DUNGEON SHOP* 💎\n${UI.PRO_BAR}\nYour ` : `🛒 *DUNGEON SHOP*\n${UI.FREE_BAR}\nYour `) + `Nexus: ${(player.gold || 0).toLocaleString()} 💠\n${FRAME}\n🩹 /dungeon shop hp [qty]     — 5,000 💠 Nexus — Restore 50% HP (party)\n🎫 /dungeon shop revive [qty] — 10,000 💠 Nexus — Revive a fallen member\n🍀 /dungeon shop luck [qty]   — 5,000 💠 Nexus — +25% claim luck (personal)\n${FRAME}\n🎒 Party inventory:\n🩹 HP Potions: ${party.sharedItems?.healthPotions || 0}\n🎫 Revive Tokens: ${party.sharedItems?.reviveTokens || 0}\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO QUARTERMASTER* — stock ${(party.sharedItems?.healthPotions || 0) + (party.sharedItems?.reviveTokens || 0)} shared items` : `\n${UI.upsell()}`) }, { quoted: msg });
      }

      const items = {
        hp: { key:'healthPotions', cost:5000, name:'Health Potion', emoji:'🩹', shared:true },
        health: { key:'healthPotions', cost:5000, name:'Health Potion', emoji:'🩹', shared:true },
        revive: { key:'reviveTokens', cost:10000, name:'Revive Token', emoji:'🎫', shared:true },
        luck:   { key:'luckPotion', cost:5000, name:'Luck Potion', emoji:'🍀', shared:false },
      };
      const item = items[shopAction];
      if (!item) return sock.sendMessage(chatId, { text: '❌ Invalid item! Try: hp | revive | luck' }, { quoted: msg });

      const qty  = parseInt(args[2]) || 1;
      const cost = item.cost * qty;
      if ((player.gold || 0) < cost) return sock.sendMessage(chatId, { text: `❌ Not enough Nexus!\nNeed: ${cost.toLocaleString()} 💠 | Have: ${(player.gold||0).toLocaleString()} 💠` }, { quoted: msg });

      player.gold -= cost;
      try { require('../../rpg/utils/TransactionLog').logSpend(player, 'dungeon_entry', cost, 0); } catch (e) {}
      if (item.shared) {
        DungeonPartyManager.addItem(party.id, item.key, qty);
      } else {
        if (!player.inventory) player.inventory = { items: [] };
        if (!player.inventory.items) player.inventory.items = [];
        for (let i = 0; i < qty; i++) player.inventory.items.push({ name: 'Luck Potion', type: 'Consumable', rarity: 'uncommon', isLuckPotion: true });
      }
      saveDatabase();
      return sock.sendMessage(chatId, { text: `✅ *${item.name} ×${qty}* purchased!\n💠 Spent: ${cost.toLocaleString()} 💠\n🏦 Nexus left: ${player.gold.toLocaleString()} 💠` }, { quoted: msg });
    }

    // ── START ─────────────────────────────────────────────────
    if (sub === 'start') {
      let party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party) return sock.sendMessage(chatId, { text: '❌ Create a party first!\n/dungeon party create' }, { quoted: msg });
      if (party.status === 'active') return sock.sendMessage(chatId, { text: '❌ Dungeon already in progress!' }, { quoted: msg });
      if (party.leader !== sender) return sock.sendMessage(chatId, { text: '❌ Only the party leader can start!' }, { quoted: msg });
      if (!DungeonPartyManager.allReady(party.id)) return sock.sendMessage(chatId, { text: '❌ Not all members ready!\nEveryone: /dungeon ready' }, { quoted: msg });
      if (party.members.length < 1) return sock.sendMessage(chatId, { text: '❌ No members in party!' }, { quoted: msg });

      const members    = party.members.map(m => db.users[m.id]).filter(u => u);
      const avgLevel   = Math.floor(members.reduce((s,m) => s + m.level, 0) / members.length);
      const available  = DungeonManager.getAvailableTypes(avgLevel);

      // Show menu if no choice given
      const choice = parseInt(args[1]);
      if (!args[1] || isNaN(choice)) {
        let txt = pro ? `${UI.PRO_BAR}\n🏰 *CHOOSE DUNGEON* 💎\n${UI.PRO_BAR}\nParty Avg Level: ${avgLevel}\n${UI.PRO_BAR}\n\n` : `🏰 *CHOOSE DUNGEON*\n${UI.FREE_BAR}\nParty Avg Level: ${avgLevel}\n${UI.FREE_BAR}\n\n`;
        if (available.length === 0) return sock.sendMessage(chatId, { text: '❌ No dungeons available!\nAll dungeons require higher level.' }, { quoted: msg });
        available.forEach((d,i) => {
          txt += `*${i+1}.* ${d.emoji} ${d.name}\n   📊 Rank: ${d.rank} | Req. Lv${d.minLevel}+\n   💭 ${d.description}\n\n`;
        });
        txt += `${FRAME}\n/dungeon start [#] to enter\n${FRAME}` + (pro ? '' : `\n${UI.upsell()}`);
        return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
      }

      const idx = choice - 1;
      if (idx < 0 || idx >= available.length) return sock.sendMessage(chatId, { text: `❌ Invalid number! Choose 1-${available.length}` }, { quoted: msg });

      const selected = available[idx];

      // Initialize dungeon state in party
      party.status = 'active';
      try { require('../../rpg/utils/CombatReset').clearParty(db, party.members); } catch (e) {} // Push #92: fresh battle state
      party.dungeon = {
        name:            selected.name,
        rank:            selected.rank,
        typeId:          selected.id,
        currentFloor:    1,
        maxFloors:       20,
        monstersDefeated: 0,
        totalMonsters:   1,
        turn:            1,
        startTime:       Date.now(),
        floorsCleared:   [],
        awaitingAdvance: false,
        currentMonster:  DungeonManager.getFloorMonster(selected.id, 1, avgLevel, members),
      };
      party._avgLevel = avgLevel;

      // Apply cooldowns
      members.forEach(m => { m.dungeonCooldown = Date.now() + 30 * 60 * 1000; });
      saveDatabase();

      const monster = party.dungeon.currentMonster;
      const dtype   = selected;
      const atmo    = dtype.atmosphere[Math.floor(Math.random() * dtype.atmosphere.length)];
      const line    = getDialogue(monster.name);
      const mBar    = BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp);
      const bonuses = getPartyBonuses(members);
      const bonusTxt = formatBonusSummary(bonuses) || '';

      return sock.sendMessage(chatId, {
        text: (pro ? `${UI.PRO_BAR}\n${dtype.emoji} *${dtype.name.toUpperCase()}* 💎\n${UI.PRO_BAR}\n` : `${dtype.emoji} *${dtype.name.toUpperCase()}*\n${UI.FREE_BAR}\n`) + `${atmo}\n${FRAME}\n📊 Rank: ${dtype.rank} | 20 Floors\n👥 Party: ${party.members.length} hunters${bonusTxt ? '\n'+bonusTxt : ''}\n⚠️ Boss floors: F5, F10, F15, F20\n${FRAME}\n🔽 *FLOOR 1*\n${FRAME}\n${monster.emoji} *${monster.name}* [Lv.${monster.level}]\n💬 "${line}"\n${FRAME}\n${mBar}\n⚔️ ATK: ${monster.stats.atk} | 🛡️ DEF: ${monster.stats.def}\n💥 Abilities: ${monster.abilities.join(', ')}\n${FRAME}\n⚔️ /dungeon attack\n⚡ /<classcmd> [skill]\n🎒 /dungeon item [hp/energy]\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO DELVE* — ${dtype.rank} · 20 floors · party of ${party.members.length}` : `\n${UI.upsell()}`)
      }, { quoted: msg });
    }

    // ── STATUS ────────────────────────────────────────────────
    if (sub === 'status') {
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party || party.status !== 'active') return sock.sendMessage(chatId, { text: '❌ Not in an active dungeon!' }, { quoted: msg });
      const dungeon = party.dungeon;
      const monster = dungeon.currentMonster;
      const mBar    = BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp);
      let txt = pro ? `${UI.PRO_BAR}\n📊 *FLOOR ${dungeon.currentFloor}/${dungeon.maxFloors}* 💎\n${UI.PRO_BAR}\n` : `📊 *FLOOR ${dungeon.currentFloor}/${dungeon.maxFloors}*\n${UI.FREE_BAR}\n`;
      txt += `${DungeonManager.isBossFloor(dungeon.currentFloor) ? '⚠️ BOSS FLOOR!' : `🔽 Floor ${dungeon.currentFloor}`}\n`;
      txt += `${monster.emoji} *${monster.name}*\n${mBar}\n❤️ ${monster.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(monster);}catch(e){return monster.stats.maxHp;}})()}\n\n`;
      txt += `👥 *Party:*\n`;
      party.members.forEach(m => {
        const mp  = db.users[m.id];
        if (!mp) return;
        const bar = BarSystem.getHPBar(mp.stats.hp, _effMax(mp), require('../../rpg/utils/UnifiedCombat').isPro(mp));
        txt += `${mp.stats.hp > 0 ? '⚔️' : '💀'} *${m.name}* — ${bar} ${mp.stats.hp}/${_effMax(mp)}\n`;
      });
      txt += `\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO READ* — ${monster.name} at ${Math.max(0, Math.round(100 * monster.stats.hp / monster.stats.maxHp))}%` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── ADVANCE ───────────────────────────────────────────────
    if (sub === 'advance') {
      // ── SOLO ADVANCE ──────────────────────────────────────
      if (db.soloDungeons && db.soloDungeons[sender]) {
        const sd = db.soloDungeons[sender];
        if (!sd.awaitingAdvance) {
          return sock.sendMessage(chatId, { text: '❌ Defeat the current enemy first!' }, { quoted: msg });
        }
        const nextFloor = sd.currentFloor + 1;
        if (nextFloor > sd.maxFloors) {
          // Complete
          awardXP(player, 'dungeon_complete', saveDatabase, sock, chatId);
          player.gold = (player.gold || 0) + sd.totalNexus;
          player.manaCrystals = (player.manaCrystals || 0) + sd.totalCrystals;
          delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
          saveDatabase();
          LevelUpManager.checkAndApplyLevelUps(player, saveDatabase, sock, chatId);
          try {
            const _ref = require('../../rpg/utils/ReferralSystem').onLevelUp(db, player);
            if (_ref) { saveDatabase(); await sock.sendMessage(chatId, { text: `🔗 *REFERRAL REWARD!*

*${_ref.recruitName}* hit Lv.3!
💠 @${_ref.referrerId.split('@')[0]} earned *10,000 Nexus*!`, mentions: [_ref.referrerId] }); }
          } catch (e) {}
          return sock.sendMessage(chatId, {
            text: (pro ? `${UI.PRO_BAR}\n🏆 *SOLO DUNGEON COMPLETE!* 💎\n${UI.PRO_BAR}\n` : `🏆 *SOLO DUNGEON COMPLETE!*\n${UI.FREE_BAR}\n`) + `✅ All 10 floors cleared!\n\n📊 *TOTAL REWARDS:*\n💠 Nexus: +${sd.totalNexus.toLocaleString()}\n💎 Mana Stones: +${sd.totalCrystals}\n${FRAME}\n💪 Well done, solo hunter!` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO DELVER* — run total ${UI.num(sd.totalNexus)} 💠` : `\n${UI.upsell()}`)
          }, { quoted: msg });
        }

        const isBoss = nextFloor % 5 === 0;
        const monster = isBoss
          ? DungeonManager.getFloorBoss(sd.dungeonTypeId, nextFloor, player.level, [player])
          : DungeonManager.getFloorMonster(sd.dungeonTypeId, nextFloor, player.level, [player]);

        // Scale down for solo
        monster.stats.hp = Math.floor(monster.stats.hp * 0.5);
        monster.stats.maxHp = monster.stats.hp;
        monster.stats.atk = Math.floor(monster.stats.atk * 0.5);
        monster.stats.def = Math.floor(monster.stats.def * 0.5);

        sd.currentFloor = nextFloor;
        sd.currentMonster = monster;
        sd.awaitingAdvance = false;
        saveDatabase();

        const dtype2 = DungeonManager.getDungeonType(sd.dungeonTypeId);
        const atmo2  = dtype2?.atmosphere[Math.floor(Math.random() * (dtype2.atmosphere.length || 1))] || '💭 You press deeper...';
        const line2  = getDialogue(monster.name);
        const mBar = BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp);
        let txt = pro ? `${UI.PRO_BAR}\n` : `${UI.FREE_BAR}\n`;
        if (isBoss) {
          txt += `⚠️ *BOSS — FLOOR ${nextFloor}!*${pro ? ' 💎' : ''}\n${FRAME}\n💭 ${monster.desc || 'A terrifying guardian blocks your path!'}\n`;
        } else {
          txt += `🔽 *FLOOR ${nextFloor}*${pro ? ' 💎' : ''}\n${FRAME}\n${atmo2}\n`;
        }
        txt += `${FRAME}\n${monster.emoji} *${monster.name}* [Lv.${monster.level}]${isBoss ? ' 🔴 BOSS' : ''}\n💬 "${line2}"\n${FRAME}\n${mBar}\n❤️ ${monster.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(monster);}catch(e){return monster.stats.maxHp;}})()} HP\n⚔️ ATK: ${monster.stats.atk} | 🛡️ DEF: ${monster.stats.def}\n💥 Abilities: ${monster.abilities.join(', ')}\n${FRAME}\n⚔️ /dungeon attack\n⚡ /<classcmd> [skill]\n🎒 /dungeon item [hp/energy]\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO SCOUT* — ATK ${monster.stats.atk} · DEF ${monster.stats.def}` : `\n${UI.upsell()}`);
        return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
      }

      // ── PARTY ADVANCE ─────────────────────────────────────
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party || party.status !== 'active') return sock.sendMessage(chatId, { text: '❌ Not in an active dungeon!' }, { quoted: msg });
      if (party.leader !== sender) return sock.sendMessage(chatId, { text: '❌ Only the party leader can advance!' }, { quoted: msg });
      const dungeon = party.dungeon;
      if (!dungeon.awaitingAdvance) return sock.sendMessage(chatId, { text: '❌ Defeat the current enemy first!' }, { quoted: msg });

      const nextFloor = dungeon.currentFloor + 1;
      if (nextFloor > dungeon.maxFloors) {
        return handleDungeonComplete(sock, chatId, party, db, saveDatabase, msg);
      }

      const members  = party.members.map(m => db.users[m.id]).filter(u => u);
      const avgLevel = party._avgLevel || Math.floor(members.reduce((s,m) => s + m.level, 0) / members.length);
      const isBoss   = DungeonManager.isBossFloor(nextFloor);
      let monster  = isBoss
        ? DungeonManager.getFloorBoss(dungeon.typeId, nextFloor, avgLevel, members)
        : DungeonManager.getFloorMonster(dungeon.typeId, nextFloor, avgLevel, members);
      // Push #88z: boss floors — 2 ELITE SOLDIERS (2× previous floor, no abilities) stand before the boss.
      dungeon.floorQueue = [];
      if (isBoss && monster) {
        try {
          const elites = DungeonManager.getFloorElites(dungeon.typeId, nextFloor, avgLevel, members);
          if (elites.length) { dungeon.floorQueue = [...elites.slice(1), monster]; monster = elites[0]; }
        } catch (e) {}
      }

      dungeon.currentFloor    = nextFloor;
      dungeon.currentMonster  = monster;
      dungeon.awaitingAdvance = false;
      dungeon.turn            = 1;
      saveDatabase();

      const dtype = DungeonManager.getDungeonType(dungeon.typeId);
      const atmo  = dtype?.atmosphere[Math.floor(Math.random() * (dtype.atmosphere.length||1))] || '💭 You press deeper...';
      const line  = getDialogue(monster.name);
      const mBar  = BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp);

      let txt = pro ? `${UI.PRO_BAR}\n` : `${UI.FREE_BAR}\n`;
      if (isBoss && monster.isElite) {
        txt += `⚠️ *BOSS FLOOR ${nextFloor}!*${pro ? ' 💎' : ''}\n${FRAME}\n🛡️ Two *ELITE SOLDIERS* guard the boss — 2× the last floor's monsters, no tricks, pure power. Cut them both down to reach it.\n`;
      } else if (isBoss) {
        txt += `⚠️ *BOSS FLOOR ${nextFloor}!*${pro ? ' 💎' : ''}\n${FRAME}\n💭 ${monster.desc || 'A terrifying guardian blocks your path!'}\n`;
      } else {
        txt += `🔽 *FLOOR ${nextFloor}*${pro ? ' 💎' : ''}\n${FRAME}\n${atmo}\n`;
      }
      txt += `${FRAME}\n${monster.emoji} *${monster.name}* [Lv.${monster.level}]${isBoss ? ' 🔴 BOSS' : ''}\n💬 "${line}"\n${FRAME}\n${mBar}\n⚔️ ATK: ${monster.stats.atk} | 🛡️ DEF: ${monster.stats.def}\n💥 Abilities: ${monster.abilities.join(', ')}\n${FRAME}` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO SCOUT* — ATK ${monster.stats.atk} · DEF ${monster.stats.def}` : `\n${UI.upsell()}`);
      return sock.sendMessage(chatId, { text: txt }, { quoted: msg });
    }

    // ── LEAVE (voluntary exit) ────────────────────────────────
    if (sub === 'leave') {
      // Solo leave — loot kept is the leave reward. NO completion bonus
      // (leaving early is not clearing; this was a free-XP exploit).
      if (db.soloDungeons && db.soloDungeons[sender]) {
        const sd = db.soloDungeons[sender];
        player.gold = (player.gold || 0) + sd.totalNexus;
        player.manaCrystals = (player.manaCrystals || 0) + sd.totalCrystals;
        delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
        saveDatabase();
        LevelUpManager.checkAndApplyLevelUps(player, saveDatabase, sock, chatId);
        try {
          const _ref = require('../../rpg/utils/ReferralSystem').onLevelUp(db, player);
          if (_ref) { saveDatabase(); await sock.sendMessage(chatId, { text: `🔗 *REFERRAL REWARD!*

*${_ref.recruitName}* hit Lv.3!
💠 @${_ref.referrerId.split('@')[0]} earned *10,000 Nexus*!`, mentions: [_ref.referrerId] }); }
        } catch (e) {}
        return sock.sendMessage(chatId, {
          text: (pro ? `${UI.PRO_BAR}\n🚪 *EXITED SOLO DUNGEON* 💎\n${UI.PRO_BAR}\n` : `🚪 *EXITED SOLO DUNGEON*\n${UI.FREE_BAR}\n`) + `Cleared ${sd.currentFloor - 1} floor(s)\n\n📦 *REWARDS KEPT:*\n💠 Nexus: +${sd.totalNexus.toLocaleString()}\n💎 Mana Stones: +${sd.totalCrystals}\n${FRAME}` + (pro ? '' : `\n${UI.upsell()}`)
        }, { quoted: msg });
      }
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party || party.status !== 'active') return sock.sendMessage(chatId, { text: '❌ Not in an active dungeon!' }, { quoted: msg });
      if (!party.dungeon.awaitingAdvance && party.leader === sender) {
        return sock.sendMessage(chatId, { text: '⚠️ You can only leave after clearing a floor!\nDefeat the current enemy first.\n\nWant to flee mid-fight? Use /dungeon flee' }, { quoted: msg });
      }
      return handleDungeonExit(sock, chatId, party, db, saveDatabase, msg, sender, false);
    }

    // ── FLEE ──────────────────────────────────────────────────
    if (sub === 'flee') {
      // Solo flee — lose all rewards
      if (db.soloDungeons && db.soloDungeons[sender]) {
        delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
        saveDatabase();
        return sock.sendMessage(chatId, { text: '🏃 *You fled the dungeon!*\n❌ All rewards lost.\n\nUse /dungeon solo to try again.' }, { quoted: msg });
      }
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party || party.status !== 'active') return sock.sendMessage(chatId, { text: '❌ Not in an active dungeon!' }, { quoted: msg });
      if (party.members.length === 1) return sock.sendMessage(chatId, { text: '⛓️ *You cannot flee!*\nYou are the last one standing!\nFight or fall!' }, { quoted: msg });
      return handleDungeonExit(sock, chatId, party, db, saveDatabase, msg, sender, true);
    }

    // ── ATTACK ────────────────────────────────────────────────
    if (TURN_SUBS.has(sub)) sock = require('../../rpg/utils/PacedSock').paced(sock); // Push #103b/#103f: 2 s between combat messages
    if (sub === 'attack') {
      // Push #88x: a BERSERK hunter does not choose — the beast picks an equipped pattern (or a wild strike).
      try {
        const TFd = require('../../rpg/utils/Transformation');
        if (TFd.isBerserk(player)) {
          const eq = (player.attackPatterns?.equipped || []).filter(Boolean);
          const pick = eq.length ? eq[Math.floor(Math.random() * eq.length)] : null;
          args = pick ? ['attack', String(pick)] : ['attack'];
          try { await sock.sendMessage(chatId, { text: `😈 *${player.name}* is BERSERK — the beast chose *${pick ? 'Attack Pattern #' + pick : 'a wild strike'}*!` }); } catch (e) {}
        }
      } catch (e) {}
      // ── ATTACK PATTERN usage: /dungeon attack <number> ────────
      const patternNum = parseInt(args[1]);
      if (!isNaN(patternNum) && patternNum > 0) {
        const { generateAttack, RANK_EMOJI } = require('../../rpg/utils/AttackPatternDB');
        const owned = player.attackPatterns?.owned || [];
        const _dngEquipped = player.attackPatterns?.equipped || [];
        if (!_dngEquipped.includes(patternNum)) {
          return sock.sendMessage(chatId, { text: '❌ Attack Pattern *#' + patternNum + '* is not equipped!\nEquip it first: /attacks equip ' + patternNum }, { quoted: msg });
        }
        if (!owned.includes(patternNum)) {
          return sock.sendMessage(chatId, { text: "❌ You don't own Attack Pattern *#" + patternNum + "*!\n/attacks owned — see your patterns\n/attacks shop — buy patterns" }, { quoted: msg });
        }
        const atk = generateAttack(patternNum);
        if (!atk) return sock.sendMessage(chatId, { text: '❌ Invalid attack pattern number.' }, { quoted: msg });

        const isSoloDng = db.soloDungeons && db.soloDungeons[sender];
        const partyDng  = DungeonPartyManager.getPartyByPlayer(sender);
        if (!isSoloDng && (!partyDng || partyDng.status !== 'active'))
          return sock.sendMessage(chatId, { text: '❌ Not in an active dungeon!' }, { quoted: msg });

        const dunSd  = isSoloDng ? db.soloDungeons[sender] : null;
        const dunPty = partyDng?.dungeon || null;
        const monster = dunSd ? dunSd.currentMonster : dunPty?.currentMonster;
        if (!monster) return sock.sendMessage(chatId, { text: '❌ No monster here.' }, { quoted: msg });
        if (dunSd  && dunSd.awaitingAdvance)  return sock.sendMessage(chatId, { text: '✅ Floor cleared! /dungeon advance' }, { quoted: msg });
        if (dunPty && dunPty.awaitingAdvance) return sock.sendMessage(chatId, { text: '✅ Floor cleared! /dungeon advance' }, { quoted: msg });

        // Frozen / stunned hunters lose their turn (tick once, then skip)
        // Batch-47: stunned loses the STRIKE via the skip-branch below —
        // the monster counter-attack still plays out.
        let _dngStunSkip = null;
        try {
          const _dngUC = require('../../rpg/utils/UnifiedCombat');
          const _dngFx = _dngUC.canAct(player);
          if (!_dngFx.canAct) {
            try { _dngUC.tickStatuses(player); } catch(e){}
            _dngStunSkip = ((r => ({ frozen: '❄️ *YOU ARE FROZEN*', stunned: '💫 *YOU ARE STUNNED*', paralyzed: '🔱 *YOU ARE PARALYZED*', feared: '😱 *YOU ARE FEARED*' }[r] || '💫 *YOU ARE STUNNED*'))(_dngFx.reason)) + ' — ' + player.name + ' cannot move this turn.\nStrike lost (0 dmg) — but the battle plays on!';
          }
        } catch(e){}

        const UCd2 = require('../../rpg/utils/UnifiedCombat');
        let finalDmg, isCrit, _dungeonUnified;
        const _cdChk = UCd2.isOnCooldown(player, atk.id);
        // Push #85: a move on cooldown is REFUSED — no turn is spent and the
        // monster does not get a free counter (it used to "skip" the turn
        // and still let the monster hit you).
        if (!_dngStunSkip && _cdChk.onCd) {
          return sock.sendMessage(chatId, { text: `⏳ *${atk.name || ('Attack #' + atk.id)}* is still on cooldown — ${UCd2.formatCd(_cdChk.remaining)} left.\nPick another equipped attack (/attacks) — your turn was NOT used.` }, { quoted: msg });
        }
        // Push #85: one move at a time — block re-entry while the previous
        // multi-message flow is still resolving.
        player._dngBusyUntil = player._dngBusyUntil || 0;
        if (player._dngBusyUntil > Date.now()) {
          return sock.sendMessage(chatId, { text: `⏳ *Your last move is still resolving!* Wait for the turn to finish before attacking again.` }, { quoted: msg });
        }
        // Fix (10-30, BUG-227): a cooldown refusal is NOT a turn — no status/transform tick, no monster counter (raid parity).
        if (!_dngStunSkip && _cdChk.onCd) {
          const _UCr = require('../../rpg/utils/UnifiedCombat');
          return sock.sendMessage(chatId, { text: `⏳ *That attack is still on cooldown* — ${_UCr.formatCd(_cdChk.remaining)} left. Pick another equipped attack; your turn was not spent.` }, { quoted: msg });
        }
        player._dngBusyUntil = Date.now() + 20000;
        try { // Push #85: released in finally
        if (_dngStunSkip || _cdChk.onCd) {
          finalDmg = 0; isCrit = false; _dungeonUnified = { missed:false, crit:false, effective:'skipped' };
          // Fix (10-30, BUG-227): a stunned hunter was ticked TWICE (once above, once here) and an attack refused for
          // cooldown ticked too — so a 3-turn transformation burned out while the hunter "did nothing". Cooldown
          // refusals now cost no turn (same as raids); stun skips tick exactly once (already done above).
          if (!_dngStunSkip) { /* cooldown refusal: no status/transform tick */ }
          else { try { UCd2.tickStatuses(monster); } catch(e){} }
          const _skipMsg = _dngStunSkip || `⏳ *attack failed — still on cooldown ${UCd2.formatCd(_cdChk.remaining)} remaining* — no turn spent. Pick another equipped attack.`;
          // store for intro patching
          player._dungeonSkipMsg = _skipMsg;
          // do not damage monster
        } else {
          const _uni = UCd2.calcMoveDamage(player, monster, atk);
          _dungeonUnified = _uni;
          if (_uni.missed) { finalDmg = 0; isCrit = false; }
          else { finalDmg = _uni.damage; isCrit = _uni.crit; monster.stats.hp = Math.max(0, monster.stats.hp - finalDmg); }
          UCd2.setCooldown(player, atk.id, atk);
          const _effTmp = UCd2.tryApplyEffect(atk, player, monster);
          if (_effTmp) player._dungeonEffTmp = _effTmp;
        }

        const re = RANK_EMOJI[atk.rank] || '⬜';

        // ── Build per-beat sections so each combat tick is its own
        //    WhatsApp message: pattern → crit (if any) → damage →
        //    status (if any) → monster counter-attack → final state.
        let introLines;
        if (player._dungeonSkipMsg) {
          const _smsg = player._dungeonSkipMsg; delete player._dungeonSkipMsg;
          introLines = [
            FRAME,
            `🥋 *ATTACK PATTERN — FAILED*${pro ? ' 💎' : ''}`,
            FRAME,
            `${re} *#${atk.id} — ${atk.name}* [${atk.rank}]`,
            _smsg,
            `_${(atk.description||atk.flavour)}_`, // batch-47: full description
            `📊 Atk×${atk.atkMult} Def×${atk.defMult} Spd×${atk.speedMult} Crit×${atk.critMult} Acc ${atk.accuracy}%`,
            FRAME,
          ];
          // clear effectLine skip duplication
          if (effectLine === _smsg) effectLine = null;
        } else {
          introLines = [
            FRAME,
            `🥋 *ATTACK PATTERN*${pro ? ' 💎' : ''}`,
            FRAME,
            `${re} *#${atk.id} — ${atk.name}* [${atk.rank}]`,
            `_${atk.description || atk.flavour}_`,
            `📊 Atk×${atk.atkMult} Def×${atk.defMult} Spd×${atk.speedMult} Crit×${atk.critMult} Acc ${atk.accuracy}%`,
            FRAME,
          ];
        }

        // Effect application — unified
        let effectLine = null;
        if (player._dungeonEffTmp) {
          const _et = player._dungeonEffTmp; delete player._dungeonEffTmp;
          effectLine = `${_et.emoji || atk.effect?.emoji || '✨'} *${_et.type}* applied! (${_et.duration}t)`;
        } else if (player._dungeonSkipMsg) {
          effectLine = player._dungeonSkipMsg; // will be handled as intro
        }

        // Quest tracking notes — keep them as small inline footnotes
        const questNotes = [];
        try {
          const { trackAndNotify } = require('../../rpg/utils/QuestDispatcher');
          const note = trackAndNotify(player, 'pattern', 1, sock, sender, chatId);
          if (note) questNotes.push(note);
          if (monster.stats.hp <= 0) {
            try { const _DS = require('../../rpg/utils/DomainSystem'); const _ar = _DS.arenaOf(dunPty || dunSd); if (_ar) { const _df = _DS.ownerFell(_ar, monster, [player]); const _cur = _DS.active(_ar); if (!_df && _cur && _cur.side === 'monster') _DS.shatter(_ar, [player], [monster]); } } catch (e) {} // z24: a dead monster's domain + its buffs are dispelled
            const kn = trackAndNotify(player, 'kill', 1, sock, sender, chatId);
            if (kn) questNotes.push(kn);
            if (dunSd && dunSd.currentFloor % 5 === 0) {
              const bn = trackAndNotify(player, 'boss', 1, sock, sender, chatId); try { if (!player.stats_history) player.stats_history = {}; player.stats_history.bossesDefeated = (player.stats_history.bossesDefeated || 0) + 1; player.bossesDefeated = (player.bossesDefeated || 0) + 1; } catch (e) {} // Push #102f (BUG-053)
              if (bn) questNotes.push(bn);
            }
          }
        } catch (e) {}

        // Tick statuses and prepend summary + damage logs at start of this turn
        let _tickSoloLogs = [];
        let _statusSolo = null;
        try {
          const UCTick = require('../../rpg/utils/UnifiedCombat');
          _tickSoloLogs = UCTick.tickStatuses(player) || [];
          const mTick = UCTick.tickStatuses(monster) || [];
          if (mTick.length) _tickSoloLogs = _tickSoloLogs.concat(mTick);
          _statusSolo = statusSummary(player) || statusSummary(monster);
        } catch(e){}
        if (_tickSoloLogs.length) introLines.unshift(_tickSoloLogs.join('\n'));
        if (_statusSolo) introLines.unshift(`⚠️ *STATUS:* ${_statusSolo}`);
        { const _sl = _succumbLine(player); if (_sl) { // Push #97 (BUG-007): ticked to death before the strike lands
          player.stats.hp = 1;
          if (dunSd) { player.gold = (player.gold || 0) + Math.floor((dunSd.totalNexus || 0) * 0.5); delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {} }
          saveDatabase();
          return sock.sendMessage(chatId, { text: [introLines.join('\n'), _sl, FRAME, `💀 *You were defeated!*`, `50% of dungeon Nexus kept.`, `/use — recover`, FRAME].join('\n') }, { quoted: msg });
        } }
        const sections = [
          { text: introLines.join('\n') },
          {
            text: [
              isCrit ? '💥 *CRITICAL HIT!*' : null,
              (_dungeonUnified && _dungeonUnified.missed) ? `💨 *Missed!* ${_dungeonUnified.missWhy || ''}`.trim() : `💥 Dealt *${finalDmg}* damage! (×${atk.dmgMult})`,
            ].filter(Boolean).join('\n'),
          },
        ];
        if (effectLine) sections.push({ text: effectLine });
        for (const n of questNotes) sections.push({ text: n });

        if (monster.stats.hp <= 0) {
          try { const _DS = require('../../rpg/utils/DomainSystem'); const _ar = _DS.arenaOf(dunPty || dunSd); if (_ar) { const _df = _DS.ownerFell(_ar, monster, [player]); const _cur = _DS.active(_ar); if (!_df && _cur && _cur.side === 'monster') _DS.shatter(_ar, [player], [monster]); } } catch (e) {} // z24: a dead monster's domain + its buffs are dispelled
          // ── Victory ─────────────────────────────────────────
          let rewardLine = '';
          if (dunSd) {
            const rewards = DungeonManager.getFloorRewards(dunSd.currentFloor, player.level, dunSd.currentFloor % 5 === 0);
            dunSd.totalNexus += Math.floor(rewards.gold * (1 + (require('../../rpg/utils/JobSystem').mod(player, 'nexusMult') || 0) / 100)); // Push #96: Treasure Hunter
            dunSd.totalCrystals += Math.floor(rewards.crystals || 0);
            dunSd.awaitingAdvance = true;
            // Unified battle win rewards (aura/BP/pass/XP)
            try { const BR=require('../../rpg/utils/BattleRewards'); const w=BR.giveBattleWinRewards(player, db, 'dungeon', player.level, sock, chatId); rewardLine = `💠 +${Math.floor(rewards.gold)} 💠  |  💎 +${Math.floor(rewards.crystals || 0)} | ${BR.formatRewards(w).replace(/\n/g,' | ')}`; } catch(e){ rewardLine = `💠 +${Math.floor(rewards.gold)} 💠  |  💎 +${Math.floor(rewards.crystals || 0)}`; }
          } else if (dunPty) {
            if (!_dngQueueNext(dunPty)) dunPty.awaitingAdvance = true;
          }
          const _nq = dunPty && !dunPty.awaitingAdvance && dunPty.currentMonster && dunPty.currentMonster !== monster ? dunPty.currentMonster : null;
          sections.push({
            text: [
              `${FRAME}`,
              `💀 *${monster.name}* defeated!`,
              rewardLine,
              ``,
              ...(_nq ? [`${_nq.isBoss ? '👹' : '🛡️'} *${_nq.name}* steps forward! [Lv.${_nq.level}]${_nq.isBoss ? ' 🔴 BOSS' : ' ⚜️ ELITE'}`, `❤️ ${_nq.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(_nq);}catch(e){return _nq.stats.maxHp;}})()} · ⚔️ ${_nq.stats.atk} · 🛡️ ${_nq.stats.def} · 💨 ${_nq.stats.speed}`, `/dungeon attack — keep fighting`]
                     : [`/dungeon advance — next floor`, `/dungeon leave   — exit with rewards`]),
              `${FRAME}`,
            ].filter(Boolean).join('\n'),
          });
          saveDatabase();
          return sock.sendMessage(chatId, { sections }, { quoted: msg });
        }

        // ── Monster counter-attack ─────────────────────────
        sections.push({ text: executeMonsterAI(monster, player, { dungeon: dunPty || dunSd, db, senderJid: sender }) });

        if (player.stats.hp <= 0) {
          player.stats.hp = 1;
          if (dunSd) {
            player.gold = (player.gold || 0) + Math.floor(dunSd.totalNexus * 0.5);
            delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
          }
          saveDatabase();
          sections.push({
            text: [
              FRAME,
              `💀 *You were defeated!*`,
              `50% of dungeon Nexus kept.`,
              `/use — recover`,
              FRAME,
            ].join('\n'),
          });
          return sock.sendMessage(chatId, { sections }, { quoted: msg });
        }

        // ── Status snapshot ───────────────────────────────
        const mBar = BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp);
        const pBar = BarSystem.getHPBar(player.stats.hp, player.stats.maxHp, require('../../rpg/utils/UnifiedCombat').isPro(player));
        sections.push({
          text: [
            FRAME,
            `${monster.emoji} *${monster.name}*`,
            `${mBar}`,
            `❤️ ${monster.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(monster);}catch(e){return monster.stats.maxHp;}})()}`,
            ``,
            `👤 *${player.name}*`,
            `${pBar}`,
            `❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}`,
            FRAME,
            `⚔️ /dungeon attack — next hit`,
            `⚡ /<classcmd> [skill]   — use a skill`,
            FRAME,
          ].join('\n'),
        });
        saveDatabase();
        return sock.sendMessage(chatId, { sections }, { quoted: msg });
        } finally { player._dngBusyUntil = 0; }
      }
      // ── End pattern block — fall through to regular attack ────
      // Push #85: plain /dungeon attack is one synchronous turn, but a spam
      // burst still queues several turns back-to-back. Short debounce.
      if ((player._dngBusyUntil || 0) > Date.now()) {
        return sock.sendMessage(chatId, { text: `⏳ *Your last move is still resolving!* Wait for the turn to finish before attacking again.` }, { quoted: msg });
      }
      player._dngBusyUntil = Date.now() + 2500;
      // ── SOLO ATTACK ───────────────────────────────────────
      if (db.soloDungeons && db.soloDungeons[sender]) {
        const sd = db.soloDungeons[sender];
        const monster = sd.currentMonster;

        if (sd.awaitingAdvance) {
          return sock.sendMessage(chatId, { text: '✅ Floor cleared!\n/dungeon advance — next floor\n/dungeon leave — exit with rewards' }, { quoted: msg });
        }

        // Status effects — Unified tick + summary for next round
        let _preStatus = statusSummary(player) || statusSummary(monster);
        const fx = StatusEffectManager.processTurnEffects(player);
        let log = '';
        if (fx.messages.length) log += fx.messages.join('\n') + '\n\n';
        else if (_preStatus) log += `⚠️ *STATUS:* ${_preStatus}\n\n`;
        { const _sl = _succumbLine(player); if (_sl) { // Push #97 (BUG-007)
          log += _sl + '\n'; player.stats.hp = 1;
          try { awardXP(player, 'dungeon_floor', saveDatabase, sock, chatId); } catch (e) {}
          player.gold = (player.gold || 0) + Math.floor((sd.totalNexus || 0) * 0.5);
          delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {} saveDatabase();
          return sock.sendMessage(chatId, { text: `${log}\n${FRAME}\n💀 *DEFEATED on Floor ${sd.currentFloor}!*\n${FRAME}\n📦 Kept 50% of earned rewards.\n💠 Nexus: +${Math.floor((sd.totalNexus || 0) * 0.5).toLocaleString()}\n/use — recover` }, { quoted: msg });
        } }
        // Batch-47: stunned loses the strike, monster still attacks.
        let _soloStunned = false;
        if (!fx.canAct) {
          log += `❌ *${player.name}* cannot move this turn — strike lost!\n💢 *But the battle plays on...*\n\n`;
          _soloStunned = true;
        }
        if (!_soloStunned) {

        // Player attacks monster — full bonus calculation like party
        const artBSolo = ArtifactSystem.calculateCombatBonusFromPlayer?.(player);
        const artAtkSolo = artBSolo?.bonuses?.atk || 0;
        const weapAtkSolo = player.weapon?.bonus || player.weapon?.attack || 0;
        PetManager.updateHunger(sender);
        const petBSolo = PetManager.getPetBattleBonus(sender);
        const petAtkSolo = petBSolo?.bonuses?.atk || 0;
        const modsSolo = StatusEffectManager.getStatModifiers(player);
        let consAtkSolo = 0;
        try { const CS=require('../../rpg/utils/ConstellationSystem'); consAtkSolo=CS.getSponsorBonus(player).atk||0; } catch(e) {}
        let _gearAtkSolo = 0, _gearCritSolo = 0;
        try { const _gb = require('../../rpg/utils/GearSystem').getEquippedBonuses(player); _gearAtkSolo = _gb.atk || 0; _gearCritSolo = _gb.crit || 0; } catch (e) {}
        const effAtkSolo = Math.floor((player.stats.atk + weapAtkSolo + artAtkSolo + petAtkSolo + consAtkSolo + _gearAtkSolo) * modsSolo.atkMod);
        const isCritSolo = Math.random() < (((player.stats.critChance || 10) + _gearCritSolo) / 100);
        const critMSolo  = 1.5 + (player.statAllocations?.critDamage || 0) * 0.01;
        const playerDmg  = Math.max(1, Math.floor(effAtkSolo * (isCritSolo ? critMSolo : 1.0)) - Math.floor(monster.stats.def * 0.4));

        // Lifesteal
        const lsPctSolo = (player.statAllocations?.lifesteal || 0) * 0.5 / 100 + _tlsOf(player);
        if (lsPctSolo > 0) {
          const healLS = Math.floor(playerDmg * lsPctSolo);
          if (healLS > 0) { player.stats.hp = Math.min(_effMax(player), player.stats.hp + healLS); log += `💚 Lifesteal: +${healLS} HP\n`; }

        // Push #55: the pet fights this round too — attack pets land their own
        // ability, support pets mend, and a clear pays the scavenger + pet XP.
        try {
          const PetCombat = require('../../rpg/utils/PetCombat');
          const _st = PetCombat.abilityStrike(sender, monster.stats, { owner: player });
          if (_st?.damage) { monster.stats.hp = Math.max(0, (monster.stats.hp || 0) - _st.damage); log += _st.line + '\n'; }
          try { if ((monster.stats.hp || 0) > 0) { const _sa = require('../../rpg/utils/ShadowArmy').strike(player, monster); if (_sa.lines.length) log += _sa.lines.join('\n') + '\n'; } } catch (e) {} // Push #96h-z19
          try { const SMs = require('../../rpg/utils/Summons'); if ((monster.stats.hp || 0) > 0) { const _ss = SMs.strike(player, monster); if (_ss.lines.length) log += _ss.lines.join('\n') + '\n'; } const _tk = SMs.tick(player); if (_tk.length) log += _tk.join('\n') + '\n'; } catch (e) {} // Push #103b
          const _ph = PetCombat.healPlayer(sender, player);
          try { const _whyP = PetCombat.whyIdle(sender, 'dungeon'); if (_whyP) log += _whyP + '\n'; } catch (e) {} // Push #101 (BUG-024)
          if (_ph.healed > 0) log += `💚 *${_ph.petName}* mended *${_ph.healed}* HP\n`;
          try { const _lg = require('../../rpg/utils/PetManager').tickLastGift(player); if (_lg && _lg.healed > 0) log += `✨ *Last Gift* (${_lg.from}): +${_lg.healed} HP · ${_lg.turnsLeft} turns left\n`; } catch (e) {}
          if ((monster.stats.hp || 0) <= 0) {
            try { const _sc = require('../../rpg/utils/ShadowArmy').registerCorpse(player, monster, 'dungeon'); if (_sc) { log += _sc + '\n'; const SA = require('../../rpg/utils/ShadowArmy'); const B = require('../../utils/buttons'); const pr = SA.buttonFor(player); if (pr) setTimeout(() => B.sendButtons(sock, chatId, { text: `👤 *${player.name}* — the shadow awaits your word.`, buttons: B.quickReplies(pr) }).catch(() => {}), 1500); } } catch (e) {} // Push #96h-z19
            const _pr = PetCombat.rewardPet(sender, { won: true, exp: 25 + (monster.level || 1) * 5 });
            if (_pr) log += _pr.join('\n') + '\n';
            const _sv = PetCombat.scavenge(sender, monster.rewardGold || monster.gold || 500);
            if (_sv.bonus > 0) {
              player.gold = (player.gold || 0) + _sv.bonus;
              log += `🐾 *${_sv.pet?.nickname || _sv.pet?.name || 'Scavenger'}* dug up *${_sv.bonus.toLocaleString()}* Nexus\n`;
            }
          }
        } catch (e) {}
        }

        monster.stats.hp = Math.max(0, monster.stats.hp - playerDmg);

        log += `${FRAME}\n⚔️ *${player.name}* attacks *${monster.name}*!\n${FRAME}\n`;
        if (isCritSolo) log += `💥 *CRITICAL HIT!*\n`;
        if (artAtkSolo > 0) log += `✨ Artifact: +${artAtkSolo} ATK!\n`;
        if (petAtkSolo > 0) log += `🐾 Pet: +${petAtkSolo} ATK!\n`;
        log += `💥 Dealt *${playerDmg}* damage!\n`;

        if (monster.stats.hp <= 0) {
          try { require('../../rpg/utils/Corpses').recordMonster(sd, { name: monster.name, level: monster.level, atk: monster.stats.atk, def: monster.stats.def, maxHp: monster.stats.maxHp, emoji: monster.emoji, isBoss: sd.currentFloor % 5 === 0 }, player.name); } catch (e) {} // Push #103b: corpse ledger
          try { const _DS = require('../../rpg/utils/DomainSystem'); const _ar = _DS.arenaOf(sd); if (_ar) { const _df = _DS.ownerFell(_ar, monster, [player]); const _cur = _DS.active(_ar); if (!_df && _cur && _cur.side === 'monster') _DS.shatter(_ar, [player], [monster]); } } catch (e) {} // z24: a dead monster's domain + its buffs are dispelled
          // Monster defeated
          const isBossSolo = sd.currentFloor % 5 === 0;
          const rewards = DungeonManager.getFloorRewards(sd.currentFloor, player.level, isBossSolo);
          const xpGain      = Math.floor(rewards.xp);
          const goldGain    = Math.floor(rewards.gold);
          const crystalGain = Math.floor(rewards.crystals || 0);

          // ── Quest tracking: kill + boss + floor ─────────────────
          try {
            const { trackAndNotify } = require('../../rpg/utils/QuestDispatcher');
            const kn = trackAndNotify(player, 'kill', 1, sock, sender, chatId);
            if (kn) log += '\n' + kn;
            if (isBossSolo) {
              const bn = trackAndNotify(player, 'boss', 1, sock, sender, chatId); try { if (!player.stats_history) player.stats_history = {}; player.stats_history.bossesDefeated = (player.stats_history.bossesDefeated || 0) + 1; player.bossesDefeated = (player.bossesDefeated || 0) + 1; } catch (e) {} // Push #102f (BUG-053)
              if (bn) log += '\n' + bn;
            }
            const fn = trackAndNotify(player, 'floor', sd.currentFloor, sock, sender, chatId);
            if (fn) log += '\n' + fn;
            if (sd.currentFloor === sd.maxFloors) {
              const cn = trackAndNotify(player, 'clear', 1, sock, sender, chatId);
              if (cn) log += '\n' + cn;
            }
            const dn = trackAndNotify(player, 'dungeon', 1, sock, sender, chatId);
            if (dn) log += '\n' + dn;
          } catch(e) {}

          sd.totalXp      += xpGain;
          sd.totalNexus    += goldGain;
          sd.totalCrystals += crystalGain;

          // Award Guild Points for Guild War (defeating dungeon monster)
          try { require('../../rpg/utils/WeeklyGuildWar').addGP(db, sender, 5, saveDatabase); } catch(e) {}

          log += `\n${FRAME}\n`;
          log += `💀 *${monster.name}* has been defeated!\n${FRAME}\n`;
          log += `💠 +${goldGain} Nexus | 💎 +${crystalGain} Mana Stones\n`;
          if (isBossSolo) {
            log += `\n👹 *BOSS DEFEATED!* You earned bonus rewards!`;
            // 25% egg drop on solo boss floors
            if (Math.random() < 0.25) {
              try {
                const { rollEggType } = require('../../rpg/utils/PetDatabase');
                const PetManager = require('../../rpg/utils/PetManager');
                const r = PetManager.giveEgg(sender, rollEggType());
                if (r.success) log += `\n🥚 *${r.egg.name}* found in the boss chamber!`;
                else log += `\n🥚 An egg was in the boss chamber… but it slipped away — ${String((r && r.message) || 'no room').replace(/^❌\s*/, '')}`; // Push #103k-e: never silent
              } catch(e) {}
            }
          }

          if (sd.currentFloor >= sd.maxFloors) {
            // Apply buff multipliers
          if (BuffManager) {
            sd.totalXp   = Math.floor(sd.totalXp   * (BuffManager.getXpMultiplier(player)   || 1));
            sd.totalNexus = Math.floor(sd.totalNexus * (BuffManager.getNexusMultiplier(player) || 1));
          }
          awardXP(player, 'dungeon_complete', saveDatabase, sock, chatId);
            player.gold         = (player.gold          || 0) + sd.totalNexus;
            player.manaCrystals = (player.manaCrystals  || 0) + sd.totalCrystals;
            delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
            saveDatabase();
            return sock.sendMessage(chatId, {
              text: `${log}\n\n${FRAME}\n🏆 *SOLO DUNGEON COMPLETE!*${pro ? ' 💎' : ''}\n${FRAME}\n✅ All 10 floors cleared!\n\n📊 *TOTAL REWARDS:*\n💠 Nexus: +${sd.totalNexus.toLocaleString()}\n💎 Mana Stones: +${sd.totalCrystals}\n${FRAME}\n💪 Well done, solo hunter!` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO DELVER* — run total ${UI.num(sd.totalNexus)} 💠` : `\n${UI.upsell()}`)
            }, { quoted: msg });
          }

          sd.awaitingAdvance = true;
          saveDatabase();
          log += `\n\n🏆 Floor ${sd.currentFloor} cleared!\n/dungeon advance — Floor ${sd.currentFloor + 1}\n/dungeon leave — Exit with rewards`;
          return sock.sendMessage(chatId, { text: log }, { quoted: msg });
        }

        } // ── end player strike (skipped when stunned) ──

        // Monster counterattacks using full AI (abilities + dialogue)
        log += executeMonsterAI(monster, player);

        // Monster status effects tick
        const mfxSolo = StatusEffectManager.processTurnEffects(monster);
        if (mfxSolo.messages.length) log += '\n' + mfxSolo.messages.join('\n') + '\n';

        const mHpBar = BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp);
        const pHpBar = BarSystem.getHPBar(player.stats.hp, player.stats.maxHp, require('../../rpg/utils/UnifiedCombat').isPro(player));

        if (player.stats.hp <= 0) {
          // Player died — give partial rewards
          player.stats.hp = 1;
          awardXP(player, 'dungeon_floor', saveDatabase, sock, chatId);
          player.gold = (player.gold  || 0) + Math.floor(sd.totalNexus * 0.5);
          delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
          saveDatabase();
          return sock.sendMessage(chatId, {
            text: `${log}\n\n${FRAME}\n💀 *DEFEATED on Floor ${sd.currentFloor}!*\n${FRAME}\n📦 Kept 50% of earned rewards.\n💠 Nexus: +${Math.floor(sd.totalNexus * 0.5)}\n${FRAME}\n🏥 Use /use to recover.`
          }, { quoted: msg });
        }

        if (!sd.turn) sd.turn = 1;
        sd.turn++;
        saveDatabase();

        log += `\n${FRAME}\n`;
        log += `${monster.emoji} *${monster.name}*\n${mHpBar}\n❤️ ${monster.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(monster);}catch(e){return monster.stats.maxHp;}})()}\n\n`;
        log += `👤 *${player.name}*\n${pHpBar}\n❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n`;
        log += `${FRAME}\n🎯 Floor ${sd.currentFloor}/10 | Turn ${sd.turn}`;
        return sock.sendMessage(chatId, { text: log }, { quoted: msg });
      }

      // ── PARTY ATTACK ──────────────────────────────────────
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party || party.status !== 'active') return sock.sendMessage(chatId, { text: '❌ No active dungeon!' }, { quoted: msg });
      if (party.dungeon.awaitingAdvance) return sock.sendMessage(chatId, { text: '✅ Floor cleared! Use /dungeon advance to go deeper, or /dungeon leave to exit.' }, { quoted: msg });

      const dungeon = party.dungeon;
      const monster = dungeon.currentMonster;

      // Status effects
      const fx = StatusEffectManager.processTurnEffects(player);
      let log = '';
      if (fx.messages.length) log += fx.messages.join('\n') + '\n\n';
      { const _sl = _succumbLine(player); if (_sl) return handlePlayerDeath(sock, chatId, party, dungeon, db, saveDatabase, msg, sender, log + _sl + '\n'); } // Push #97 (BUG-007)
      if (!fx.canAct) { log += `❌ ${player.name} cannot act this turn!`; return sock.sendMessage(chatId, { text: log }, { quoted: msg }); }

      // Damage calc
      const artB  = ArtifactSystem.calculateCombatBonusFromPlayer?.(player);
      const artAtk = artB?.bonuses?.atk || 0;
      const weapAtk = player.weapon?.bonus || player.weapon?.attack || 0;
      PetManager.updateHunger(sender);
      const petB   = PetManager.getPetBattleBonus(sender);
      const petAtk = petB?.bonuses?.atk || 0;
      const mods   = StatusEffectManager.getStatModifiers(player);
      let consAtkDungeon = 0;
      try { const CS=require('../../rpg/utils/ConstellationSystem'); consAtkDungeon=CS.getSponsorBonus(player).atk||0; } catch(e) {}
      let _gearAtkD = 0;
      try { _gearAtkD = require('../../rpg/utils/GearSystem').getEquippedBonuses(player).atk || 0; } catch (e) {}
      const effAtk = Math.floor((player.stats.atk + weapAtk + artAtk + petAtk + consAtkDungeon + _gearAtkD) * mods.atkMod);
      const isCrit  = Math.random() < (0.10 + (player.statAllocations?.critChance || 0) * 0.005);
      const critM   = 1.5 + (player.statAllocations?.critDamage || 0) * 0.01;
      let dmg       = Math.max(1, Math.floor(effAtk * (isCrit ? critM : 1.0)) - Math.floor(monster.stats.def * 0.4));

      // Lifesteal
      const lsPct = (player.statAllocations?.lifesteal || 0) * 0.5 / 100 + _tlsOf(player);
      if (lsPct > 0) {
        const heal = Math.floor(dmg * lsPct);
        if (heal > 0) { player.stats.hp = Math.min(_effMax(player), player.stats.hp + heal); log += `💚 Lifesteal: +${heal} HP\n`; }
        // Push #55: the pet fights this round too — attack pets land their own
        // ability, support pets mend, and a clear pays the scavenger + pet XP.
        try {
          const PetCombat = require('../../rpg/utils/PetCombat');
          const _st = PetCombat.abilityStrike(sender, monster.stats, { owner: player });
          if (_st?.damage) { monster.stats.hp = Math.max(0, (monster.stats.hp || 0) - _st.damage); log += _st.line + '\n'; }
          try { if ((monster.stats.hp || 0) > 0) { const _sa = require('../../rpg/utils/ShadowArmy').strike(player, monster); if (_sa.lines.length) log += _sa.lines.join('\n') + '\n'; } } catch (e) {} // Push #96h-z19
          try { const SMs = require('../../rpg/utils/Summons'); if ((monster.stats.hp || 0) > 0) { const _ss = SMs.strike(player, monster, { party: (party.members || []).map(m => db.users[m.id]).filter(Boolean) }); if (_ss.lines.length) log += _ss.lines.join('\n') + '\n'; } const _tk = SMs.tick(player); if (_tk.length) log += _tk.join('\n') + '\n'; } catch (e) {} // Push #103b
          const _ph = PetCombat.healPlayer(sender, player);
          try { const _whyP = PetCombat.whyIdle(sender, 'dungeon'); if (_whyP) log += _whyP + '\n'; } catch (e) {} // Push #101 (BUG-024)
          if (_ph.healed > 0) log += `💚 *${_ph.petName}* mended *${_ph.healed}* HP\n`;
          try { const _lg = require('../../rpg/utils/PetManager').tickLastGift(player); if (_lg && _lg.healed > 0) log += `✨ *Last Gift* (${_lg.from}): +${_lg.healed} HP · ${_lg.turnsLeft} turns left\n`; } catch (e) {}
          if ((monster.stats.hp || 0) <= 0) {
            try { const _sc = require('../../rpg/utils/ShadowArmy').registerCorpse(player, monster, 'dungeon'); if (_sc) { log += _sc + '\n'; const SA = require('../../rpg/utils/ShadowArmy'); const B = require('../../utils/buttons'); const pr = SA.buttonFor(player); if (pr) setTimeout(() => B.sendButtons(sock, chatId, { text: `👤 *${player.name}* — the shadow awaits your word.`, buttons: B.quickReplies(pr) }).catch(() => {}), 1500); } } catch (e) {} // Push #96h-z19
            const _pr = PetCombat.rewardPet(sender, { won: true, exp: 25 + (monster.level || 1) * 5 });
            if (_pr) log += _pr.join('\n') + '\n';
            const _sv = PetCombat.scavenge(sender, monster.rewardGold || monster.gold || 500);
            if (_sv.bonus > 0) {
              player.gold = (player.gold || 0) + _sv.bonus;
              log += `🐾 *${_sv.pet?.nickname || _sv.pet?.name || 'Scavenger'}* dug up *${_sv.bonus.toLocaleString()}* Nexus\n`;
            }
          }
        } catch (e) {}
      }

      monster.stats.hp -= dmg;
      dungeon.turn++;

      log += `${FRAME}\n⚔️ *${player.name}* attacks!\n${FRAME}\n`;
      if (isCrit) log += `💥 *CRITICAL HIT!*\n`;
      if (artAtk > 0) log += `✨ Artifact: +${artAtk} ATK!\n`;
      if (petAtk > 0) log += `🐾 Pet: +${petAtk} ATK!\n`;
      log += `💥 Dealt *${dmg}* damage!\n`;

      if (monster.stats.hp <= 0) {
        try { require('../../rpg/utils/Corpses').recordMonster(dungeon, { name: monster.name, level: monster.level, atk: monster.stats.atk, def: monster.stats.def, maxHp: monster.stats.maxHp, emoji: monster.emoji, isBoss: !!monster.isBoss }, player.name); } catch (e) {} // Push #103b: corpse ledger
        // ── Quest tracking: kill + boss + floor (party) ───────────
        try {
          const { trackAndNotify } = require('../../rpg/utils/QuestDispatcher');
          const kn = trackAndNotify(player, 'kill', 1, sock, sender, chatId);
          if (kn) log += '\n' + kn;
          if (dungeon.currentFloor % 5 === 0) {
            const bn = trackAndNotify(player, 'boss', 1, sock, sender, chatId); try { if (!player.stats_history) player.stats_history = {}; player.stats_history.bossesDefeated = (player.stats_history.bossesDefeated || 0) + 1; player.bossesDefeated = (player.bossesDefeated || 0) + 1; } catch (e) {} // Push #102f (BUG-053)
            if (bn) log += '\n' + bn;
          }
          const fn = trackAndNotify(player, 'floor', dungeon.currentFloor, sock, sender);
          if (fn) log += '\n' + fn;
          if (dungeon.currentFloor === dungeon.maxFloors) {
            const cn = trackAndNotify(player, 'clear', 1, sock, sender, chatId);
            if (cn) log += '\n' + cn;
          }
          const dn = trackAndNotify(player, 'dungeon', 1, sock, sender, chatId);
          if (dn) log += '\n' + dn;
        } catch(e) {}
        return handleMonsterDefeat(sock, chatId, party, monster, dungeon, db, saveDatabase, msg, sender, log);
      }

      log += executeMonsterAI(monster, player, { dungeon, db, senderJid: sender });

      const mfx = StatusEffectManager.processTurnEffects(monster);
      if (mfx.messages.length) log += '\n' + mfx.messages.join('\n') + '\n';

      if (player.stats.hp <= 0) {
        return handlePlayerDeath(sock, chatId, party, dungeon, db, saveDatabase, msg, sender, log);
      }

      saveDatabase();
      log += `\n${FRAME}\n`;
      log += `👤 *${player.name}* ❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n${BarSystem.getHPBar(player.stats.hp, player.stats.maxHp, require('../../rpg/utils/UnifiedCombat').isPro(player))}\n`;
      log += `\n${monster.emoji} *${monster.name}*\n${BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp)}\n`;
      log += `${FRAME}\n🎯 Floor ${dungeon.currentFloor}/20 | Turn ${dungeon.turn}`;
      return sock.sendMessage(chatId, { text: log }, { quoted: msg });
    }

    // ── USE SKILL ─────────────────────────────────────────────
    if (sub === 'classcmd') {
      // ── SOLO SKILL ────────────────────────────────────────
      if (db.soloDungeons && db.soloDungeons[sender]) {
        const sd = db.soloDungeons[sender];
        if (sd.awaitingAdvance) return sock.sendMessage(chatId, { text: '✅ Floor cleared! /dungeon advance or /dungeon leave' }, { quoted: msg });

        const skillName = args.slice(1).join(' ').toLowerCase();
        if (!skillName) return sock.sendMessage(chatId, { text: '❌ Usage: /<classcmd> [skill]' }, { quoted: msg });
        { const check = require('../../rpg/utils/SkillCatalog').resolveCastSkill(player, skillName, { allowLibrary: true }); if (check.passive) return sock.sendMessage(chatId, { text: check.error }, { quoted: msg }); }

        // Push #103b: SUMMONS (corpses · horde · totems · possession) — multi-message lore, no turn spent
        try {
          const SMx = require('../../rpg/utils/Summons'); const SCs = require('../../rpg/utils/SkillCatalog');
          const _pS = SCs.resolveSkill(player, skillName, { allowLibrary: true }); const _eS = _pS.ok ? (_pS.entry || _pS.skill) : null;
          if (_eS && SMx.isSummonSkill(_eS)) {
            const _r = SMx.cast(player, _eS, sd, { party: [player], target: sd.currentMonster });
            if (!_r.ok) return sock.sendMessage(chatId, { text: `❌ ${_r.error}` }, { quoted: msg });
            saveDatabase();
            const _ms = (_r.messages || []).filter(Boolean);
            for (let i = 0; i < _ms.length; i++) { await sock.sendMessage(chatId, { text: _ms[i] + (i === _ms.length - 1 ? `\n⚡ −${_r.energyCost} energy · 🕊️ Summoning does not use your turn.` : '') }, i === 0 ? { quoted: msg } : {}); if (i < _ms.length - 1) await new Promise(r => setTimeout(r, 2000)); }
            return;
          }
        } catch (e) { console.error('[dungeon] summon cast:', e.message); }
        const monster = sd.currentMonster;
        const fx = StatusEffectManager.processTurnEffects(player);
        let log = '';
        if (fx.messages.length) log += fx.messages.join('\n') + '\n\n';
        { const _sl = _succumbLine(player); if (_sl) { // Push #97 (BUG-007)
          log += _sl + '\n'; player.stats.hp = 1;
          try { awardXP(player, 'dungeon_floor', saveDatabase, sock, chatId); } catch (e) {}
          player.gold = (player.gold || 0) + Math.floor((sd.totalNexus || 0) * 0.5);
          delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {} saveDatabase();
          return sock.sendMessage(chatId, { text: `${log}\n${FRAME}\n💀 *DEFEATED on Floor ${sd.currentFloor}!*\n${FRAME}\n📦 Kept 50% of earned rewards.\n💠 Nexus: +${Math.floor((sd.totalNexus || 0) * 0.5).toLocaleString()}\n/use — recover` }, { quoted: msg });
        } }
        const _zenkaiAct = (() => { try { return /saiyan\s+zenkai\s+surge/i.test(String((args || []).join(' '))); } catch (e) { return false; } })(); // DJO revamp
        if (!fx.canAct && !_zenkaiAct) { log += `❌ ${player.name} cannot act!`; return sock.sendMessage(chatId, { text: log }, { quoted: msg }); }
        if (!fx.canUseSkills && !_zenkaiAct) { log += `🤐 ${player.name} is SILENCED — skills locked!`; return sock.sendMessage(chatId, { text: log }, { quoted: msg }); }

        const className = typeof player.class === 'string' ? player.class : player.class?.name  || 'Awaiting';
        // Build player entity with artifact bonuses applied
        const _artStats = ArtifactSystem?.getEquippedArtifactStats ? ArtifactSystem.getEquippedArtifactStats(player) : {};
        const _atkBoost = BuffManager?.getAtkBoost ? BuffManager.getAtkBoost(player) : 0;
        let _gearB = {};
        try { _gearB = require('../../rpg/utils/GearSystem').getEquippedBonuses(player) || {}; } catch (e) {}
        const pStats = { ...player.stats,
          atk: (player.stats.atk || 0) + (_artStats.atk || 0) + _atkBoost + (_gearB.atk || 0),
          def: (player.stats.def || 0) + (_artStats.def || 0) + (_gearB.def || 0),
          critChance: (player.stats.critChance || 0) + (_artStats.critChance || 0) + (_gearB.crit || 0)
        };
        const pEnt = { name: player.name, stats: pStats, skills: player.skills, class: { name: className }, awakenRank: player.awakenRank, hunterRank: player.hunterRank, rank: player.rank, level: player.level, inventory: player.inventory, jid: player.jid || sender, tempBuffs: (player.tempBuffs = player.tempBuffs || {}), energyType: player.energyType || 'Energy', /* Fix (10-26, BUG-176): rank-locked skills read the hunter's awakening rank; self-buffs land on the REAL player (shared tempBuffs) */ statusEffects: player.statusEffects || [], weapon: player.weapon };
        for (const [k,v] of Object.entries(player)) if (k.startsWith('saiyan') || k.startsWith('_saiyan')) pEnt[k]=v;
        const mEnt = { name: monster.name, stats: monster.stats, skills: {}, abilities: monster.abilities || [], statusEffects: monster.statusEffects || [], tempBuffs: (monster.tempBuffs = monster.tempBuffs || {}) };

        let _burstD = null; // Push #103b: corpse-burst skills eat REAL corpses
        try { const SMb = require('../../rpg/utils/Summons'); const _pb = require('../../rpg/utils/SkillCatalog').resolveSkill(player, skillName, { allowLibrary: true }); if (_pb.ok && SMb.isBurstSkill(_pb.entry || _pb.skill)) { _burstD = SMb.corpseBurst(player, _pb.entry || _pb.skill, sd); if (!_burstD.ok) return sock.sendMessage(chatId, { text: `❌ ${_burstD.error}` }, { quoted: msg }); } } catch (e) { _burstD = null; }
        const result = ImprovedCombat.executeSkill(pEnt, mEnt, skillName);
        for (const k of Object.keys(player)) if (k.startsWith('saiyan') || k.startsWith('_saiyan')) delete player[k];
        for (const [k,v] of Object.entries(pEnt)) if (k.startsWith('saiyan') || k.startsWith('_saiyan')) player[k]=v;
        if (!result.success) return sock.sendMessage(chatId, { text: `❌ ${result.message}` }, { quoted: msg });
        if (_burstD && _burstD.used && result.damage > 0) { const _ex = Math.floor(result.damage * (_burstD.bonusMult - 1)); mEnt.stats.hp = Math.max(0, (mEnt.stats.hp || 0) - _ex); result.message = `${_burstD.lines.join('\n')}\n${result.message}${_ex > 0 ? `\n💥 Corpse-fire adds *${_ex.toLocaleString()}* damage.` : ''}`; }
        if (mEnt.stats.hp <= 0) { try { require('../../rpg/utils/Corpses').recordMonster(sd, { name: monster.name, level: monster.level, atk: mEnt.stats.atk, def: mEnt.stats.def, maxHp: mEnt.stats.maxHp, emoji: monster.emoji, isBoss: !!monster.isBoss }, player.name); } catch (e) {} } // Push #103b

        player.stats.hp      = pEnt.stats.hp;
        player.stats.energy  = pEnt.stats.energy;
        try { require('../../rpg/utils/RegenManager').raidTurnEnergy(player); } catch (e) {} // Push #103f: in-battle rank regen (time based)
        player.statusEffects = pEnt.statusEffects;
        monster.stats        = mEnt.stats;
        monster.statusEffects = mEnt.statusEffects;
        if (!sd.turn) sd.turn = 1;
        sd.turn++;

        log += result.message + '\n\n';

        if (monster.stats.hp <= 0) {
          try { const _DS = require('../../rpg/utils/DomainSystem'); const _ar = _DS.arenaOf(sd); if (_ar) { const _df = _DS.ownerFell(_ar, monster, [player]); const _cur = _DS.active(_ar); if (!_df && _cur && _cur.side === 'monster') _DS.shatter(_ar, [player], [monster]); } } catch (e) {} // z24: a dead monster's domain + its buffs are dispelled
          const isBossSk = sd.currentFloor % 5 === 0;
          const rewards  = DungeonManager.getFloorRewards(sd.currentFloor, player.level, isBossSk);
          const xpGain   = Math.floor(rewards.xp);
          const goldGain = Math.floor(rewards.gold * (1 + (require('../../rpg/utils/JobSystem').mod(player, 'nexusMult') || 0) / 100)); // Push #96: Treasure Hunter
          const crysGain = Math.floor(rewards.crystals || 0);
          sd.totalXp += xpGain; sd.totalNexus += goldGain; sd.totalCrystals += crysGain;

          // ── Quest tracking: kill + boss + floor (solo skill) ─────
          try {
            const { trackAndNotify } = require('../../rpg/utils/QuestDispatcher');
            const kn = trackAndNotify(player, 'kill', 1, sock, sender, chatId);
            if (kn) log += '\n' + kn;
            if (isBossSk) {
              const bn = trackAndNotify(player, 'boss', 1, sock, sender, chatId); try { if (!player.stats_history) player.stats_history = {}; player.stats_history.bossesDefeated = (player.stats_history.bossesDefeated || 0) + 1; player.bossesDefeated = (player.bossesDefeated || 0) + 1; } catch (e) {} // Push #102f (BUG-053)
              if (bn) log += '\n' + bn;
            }
            const fn = trackAndNotify(player, 'floor', sd.currentFloor, sock, sender, chatId);
            if (fn) log += '\n' + fn;
            if (sd.currentFloor === sd.maxFloors) {
              const cn = trackAndNotify(player, 'clear', 1, sock, sender, chatId);
              if (cn) log += '\n' + cn;
            }
            const dn = trackAndNotify(player, 'dungeon', 1, sock, sender, chatId);
            if (dn) log += '\n' + dn;
          } catch(e) {}

          log += `${FRAME}\n💀 *${monster.name}* has been defeated!\n${FRAME}\n`;
          log += `💠 +${goldGain} Nexus | 💎 +${crysGain} Mana Stones\n`;
          log += `💠 *Total earned this run: ${sd.totalNexus.toLocaleString()}g*\n`;
          if (isBossSk) log += `\n👹 *BOSS DEFEATED!* Bonus rewards earned!`;

          if (sd.currentFloor >= sd.maxFloors) {
            // Apply buff multipliers
          if (BuffManager) {
            sd.totalXp   = Math.floor(sd.totalXp   * (BuffManager.getXpMultiplier(player)   || 1));
            sd.totalNexus = Math.floor(sd.totalNexus * (BuffManager.getNexusMultiplier(player) || 1));
          }
          awardXP(player, 'dungeon_complete', saveDatabase, sock, chatId);
            player.gold         = (player.gold          || 0) + sd.totalNexus;
            player.manaCrystals = (player.manaCrystals  || 0) + sd.totalCrystals;
            delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
            saveDatabase();
            return sock.sendMessage(chatId, {
              text: `${log}\n\n${FRAME}\n🏆 *SOLO DUNGEON COMPLETE!*${pro ? ' 💎' : ''}\n${FRAME}\n✅ All 10 floors cleared!\n\n📊 *TOTAL REWARDS:*\n💠 Nexus: +${sd.totalNexus.toLocaleString()}\n💎 Mana Stones: +${sd.totalCrystals}\n${FRAME}\n💪 Well done, solo hunter!` + (pro ? `\n${UI.PRO_MINI}\n💎 *PRO DELVER* — run total ${UI.num(sd.totalNexus)} 💠` : `\n${UI.upsell()}`)
            }, { quoted: msg });
          }

          sd.awaitingAdvance = true;
          saveDatabase();
          log += `\n\n🏆 Floor ${sd.currentFloor} cleared!\n/dungeon advance — Floor ${sd.currentFloor + 1}\n/dungeon leave — Exit with rewards`;
          return sock.sendMessage(chatId, { text: log }, { quoted: msg });
        }

        log += executeMonsterAI(monster, player);
        const mfxSk = StatusEffectManager.processTurnEffects(monster);
        if (mfxSk.messages.length) log += '\n' + mfxSk.messages.join('\n') + '\n';

        if (player.stats.hp <= 0) {
          player.stats.hp = 1;
          awardXP(player, 'dungeon_floor', saveDatabase, sock, chatId);
          player.gold = (player.gold  || 0) + Math.floor(sd.totalNexus * 0.5);
          delete db.soloDungeons[sender]; try { require('../../rpg/utils/Summons').clear(player); require('../../rpg/utils/Transformation').clearFightUse(player); } catch (e) {}
          saveDatabase();
          return sock.sendMessage(chatId, {
            text: `${log}\n\n${FRAME}\n💀 *DEFEATED on Floor ${sd.currentFloor}!*\n${FRAME}\n📦 Kept 50% of earned rewards.\n💠 Nexus: +${Math.floor(sd.totalNexus * 0.5)}\n${FRAME}\n🏥 Use /use to recover.`
          }, { quoted: msg });
        }

        saveDatabase();
        log += `\n${FRAME}\n${monster.emoji} *${monster.name}*\n${BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp)}\n❤️ ${monster.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(monster);}catch(e){return monster.stats.maxHp;}})()}\n\n👤 *${player.name}*\n${BarSystem.getHPBar(player.stats.hp, player.stats.maxHp, require('../../rpg/utils/UnifiedCombat').isPro(player))}\n❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n${FRAME}\n🎯 Floor ${sd.currentFloor}/10 | Turn ${sd.turn}`;
        return sock.sendMessage(chatId, { text: log }, { quoted: msg });
      }

      // ── PARTY SKILL ───────────────────────────────────────
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party || party.status !== 'active') return sock.sendMessage(chatId, { text: '❌ No active dungeon!' }, { quoted: msg });
      if (party.dungeon.awaitingAdvance) return sock.sendMessage(chatId, { text: '✅ Floor cleared! /dungeon advance or /dungeon leave' }, { quoted: msg });

      const skillName = args.slice(1).join(' ').replace(/@\S+/g, '').trim().toLowerCase();
      if (!skillName) return sock.sendMessage(chatId, { text: '❌ Usage: /<classcmd> [skill]' }, { quoted: msg });
        { const check = require('../../rpg/utils/SkillCatalog').resolveCastSkill(player, skillName, { allowLibrary: true }); if (check.passive) return sock.sendMessage(chatId, { text: check.error }, { quoted: msg }); }

      const dungeon = party.dungeon;
      const monster = dungeon.currentMonster;

        // Push #103b: SUMMONS (corpses · horde · totems · possession) — multi-message lore, no turn spent
        try {
          const SMx = require('../../rpg/utils/Summons'); const SCs = require('../../rpg/utils/SkillCatalog');
          const _pS = SCs.resolveSkill(player, skillName, { allowLibrary: true }); const _eS = _pS.ok ? (_pS.entry || _pS.skill) : null;
          if (_eS && SMx.isSummonSkill(_eS)) {
            const _r = SMx.cast(player, _eS, dungeon, { party: (party.members || []).map(m => db.users[m.id]).filter(Boolean), target: dungeon.currentMonster });
            if (!_r.ok) return sock.sendMessage(chatId, { text: `❌ ${_r.error}` }, { quoted: msg });
            saveDatabase();
            const _ms = (_r.messages || []).filter(Boolean);
            for (let i = 0; i < _ms.length; i++) { await sock.sendMessage(chatId, { text: _ms[i] + (i === _ms.length - 1 ? `\n⚡ −${_r.energyCost} energy · 🕊️ Summoning does not use your turn.` : '') }, i === 0 ? { quoted: msg } : {}); if (i < _ms.length - 1) await new Promise(r => setTimeout(r, 2000)); }
            return;
          }
        } catch (e) { console.error('[dungeon] summon cast:', e.message); }
      // Push #88: SUPPORT CAST in the tower — heal/buff a teammate (or self)
      // without spending the turn; the monster does not counter.
      try {
        const SCd = require('../../rpg/utils/SkillCatalog');
        const _pre = SCd.resolveSkill(player, skillName, { allowLibrary: true });
        const _e = _pre.ok ? (_pre.entry || _pre.skill) : null;
        const _t = _e ? String(_e.type || '').toLowerCase() : '';
        if (_e && (_t === 'heal' || _t === 'buff')) {
          const _mentioned = require('../../utils/target').resolveAll(msg, []);
          let tgtJid = sender, tgt = player;
          if (_mentioned.length) {
            const mj = _mentioned[0];
            const num = (j) => String(j || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
            const inParty = (party.members || []).find(m => num(m.id) === num(mj) || m.id === mj);
            if (!inParty) return sock.sendMessage(chatId, { text: `❌ That hunter is not in your dungeon party.` }, { quoted: msg });
            tgt = db.users[inParty.id] || db.users[mj];
            if (!tgt) return sock.sendMessage(chatId, { text: `❌ Could not find that hunter's profile.` }, { quoted: msg });
            tgtJid = inParty.id;
          }
          const GRs = require('../../rpg/dungeons/GateRaid');
          const fakeGate = { raid: { members: (party.members || []).map(m => ({ id: m.id, name: db.users[m.id]?.name || m.name })) }, rank: dungeon.rank || 'E' };
          const _sc = GRs.supportCast(player, sender, tgt, tgtJid, skillName, fakeGate, db);
          if (!_sc.ok) return sock.sendMessage(chatId, { text: `❌ ${_sc.error}` }, { quoted: msg });
          // healer aggro in the tower: monster remembers the healer for 3 turns
          // Push #88f: only a Healer-class hunter who actually HEALED draws aggro.
          { let _hc=false; try { _hc=/^healer$/i.test(String(require('../../rpg/utils/ClassPower').baseClassName(player)||'')); } catch(e){} if (_hc && _sc.isHeal) dungeon.healerAggro = { id: sender, name: player.name, turns: 3 }; }
          saveDatabase();
          if (_sc.isHeal) { try { require('../../rpg/utils/QuestDispatcher').trackAndNotify(player, 'heal', 1, sock, sender, chatId); } catch (e) {} } // Push #97 (BUG-011)
          const _self = tgtJid === sender && !_sc.party;
          return sock.sendMessage(chatId, { text: [
            `${_sc.isHeal ? '💚' : '✨'} *SUPPORT — ${_sc.skill.name}*`,
            `🙌 *${player.name}* ${_sc.isHeal ? 'heals' : 'buffs'} ${_sc.party ? 'the *whole party*' : _self ? 'themself' : `*${tgt.name}*`}!`,
            ..._sc.lines,
            ``,
            `🕊️ Support casts don't use your turn — the monster does not counter.`,
          ].join('\n'), mentions: _self ? [] : [tgtJid] }, { quoted: msg });
        }
      } catch (e) { console.error('[dungeon] support cast:', e.message); }

      const fx      = StatusEffectManager.processTurnEffects(player);
      let log = '';
      if (fx.messages.length) log += fx.messages.join('\n') + '\n\n';
      { const _sl = _succumbLine(player); if (_sl) return handlePlayerDeath(sock, chatId, party, dungeon, db, saveDatabase, msg, sender, log + _sl + '\n'); } // Push #97 (BUG-007)
      const _zenkaiAct = (() => { try { return /saiyan\s+zenkai\s+surge/i.test(String((args || []).join(' '))); } catch (e) { return false; } })(); // DJO revamp
      if (!fx.canAct && !_zenkaiAct) { log += `❌ ${player.name} cannot act!`; return sock.sendMessage(chatId, { text: log }, { quoted: msg }); }
      if (!fx.canUseSkills && !_zenkaiAct) { log += `🤐 ${player.name} is SILENCED — skills locked!`; return sock.sendMessage(chatId, { text: log }, { quoted: msg }); }

      const className = typeof player.class === 'string' ? player.class : player.class?.name  || 'Awaiting';
      const pEnt = { name: player.name, stats: player.stats, skills: player.skills, class: { name: className }, awakenRank: player.awakenRank, hunterRank: player.hunterRank, rank: player.rank, level: player.level, inventory: player.inventory, jid: player.jid || sender, tempBuffs: (player.tempBuffs = player.tempBuffs || {}), energyType: player.energyType || 'Energy', /* Fix (10-26, BUG-176): rank-locked skills read the hunter's awakening rank; self-buffs land on the REAL player (shared tempBuffs) */ statusEffects: player.statusEffects || [] };
      const mEnt = { name: monster.name, stats: monster.stats, skills: {}, abilities: monster.abilities || [], statusEffects: monster.statusEffects || [], tempBuffs: (monster.tempBuffs = monster.tempBuffs || {}) };

      let _burstD = null; // Push #103b: corpse-burst skills eat REAL corpses
      try { const SMb = require('../../rpg/utils/Summons'); const _pb = require('../../rpg/utils/SkillCatalog').resolveSkill(player, skillName, { allowLibrary: true }); if (_pb.ok && SMb.isBurstSkill(_pb.entry || _pb.skill)) { _burstD = SMb.corpseBurst(player, _pb.entry || _pb.skill, dungeon); if (!_burstD.ok) return sock.sendMessage(chatId, { text: `❌ ${_burstD.error}` }, { quoted: msg }); } } catch (e) { _burstD = null; }
      const result = ImprovedCombat.executeSkill(pEnt, mEnt, skillName);
        for (const k of Object.keys(player)) if (k.startsWith('saiyan') || k.startsWith('_saiyan')) delete player[k];
        for (const [k,v] of Object.entries(pEnt)) if (k.startsWith('saiyan') || k.startsWith('_saiyan')) player[k]=v;
      if (!result.success) return sock.sendMessage(chatId, { text: `❌ ${result.message}` }, { quoted: msg });
      if (_burstD && _burstD.used && result.damage > 0) { const _ex = Math.floor(result.damage * (_burstD.bonusMult - 1)); mEnt.stats.hp = Math.max(0, (mEnt.stats.hp || 0) - _ex); result.message = `${_burstD.lines.join('\n')}\n${result.message}${_ex > 0 ? `\n💥 Corpse-fire adds *${_ex.toLocaleString()}* damage.` : ''}`; }
      if (mEnt.stats.hp <= 0) { try { require('../../rpg/utils/Corpses').recordMonster(dungeon, { name: monster.name, level: monster.level, atk: mEnt.stats.atk, def: mEnt.stats.def, maxHp: mEnt.stats.maxHp, emoji: monster.emoji, isBoss: !!monster.isBoss }, player.name); } catch (e) {} } // Push #103b

      player.stats.hp     = pEnt.stats.hp;
      player.stats.energy = pEnt.stats.energy;
      try { require('../../rpg/utils/RegenManager').raidTurnEnergy(player); } catch (e) {} // Push #103f: in-battle rank regen (time based)
      player.statusEffects = pEnt.statusEffects;
      monster.stats       = mEnt.stats;
      monster.statusEffects = mEnt.statusEffects;
      dungeon.turn++;

      log += result.message + '\n\n';

      if (monster.stats.hp <= 0) {
        return handleMonsterDefeat(sock, chatId, party, monster, dungeon, db, saveDatabase, msg, sender, log);
      }

      log += executeMonsterAI(monster, player, { dungeon, db, senderJid: sender });
      if (player.stats.hp <= 0) return handlePlayerDeath(sock, chatId, party, dungeon, db, saveDatabase, msg, sender, log);

      saveDatabase();
      log += `\n${FRAME}\n👤 *${player.name}* ❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n${BarSystem.getHPBar(player.stats.hp, player.stats.maxHp, require('../../rpg/utils/UnifiedCombat').isPro(player))}\n\n${monster.emoji} *${monster.name}*\n${BarSystem.getMonsterHPBar(monster.stats.hp, monster.stats.maxHp)}\n${FRAME}\n🎯 Floor ${dungeon.currentFloor}/20`;
      return sock.sendMessage(chatId, { text: log }, { quoted: msg });
    }

    // ── ITEM ──────────────────────────────────────────────────
    if (sub === 'item') {
      // ── SOLO ITEM ─────────────────────────────────────────
      if (db.soloDungeons && db.soloDungeons[sender]) {
        const itemType = args[1]?.toLowerCase();
        if (itemType === 'hp' || itemType === 'health') {
          const potions = player.inventory?.healthPotions || 0;
          if (potions <= 0) return sock.sendMessage(chatId, { text: '❌ No Health Potions!\nBuy some: /shop buy 1 5' }, { quoted: msg });
          player.inventory.healthPotions--;
          const heal = Math.floor(player.stats.maxHp * 0.5);
          player.stats.hp = Math.min(_effMax(player), player.stats.hp + heal);
          saveDatabase();
          try { require('../../rpg/utils/QuestDispatcher').trackBattleHeal(player, db, sock, sender, chatId); } catch (e) {} // Push #97 (BUG-011)
          return sock.sendMessage(chatId, { text: `🩹 Healed *+${heal} HP*!\n❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n🩹 Potions left: ${player.inventory.healthPotions}` }, { quoted: msg });
        }
        if (itemType === 'ep' || itemType === 'energy') {
          return sock.sendMessage(chatId, { text: '❌ *Energy potions no longer exist.* Energy refills by rank outside battle — check /use energy.' }, { quoted: msg });
        }
        return sock.sendMessage(chatId, { text: '❌ Usage: /dungeon item hp OR /dungeon item energy' }, { quoted: msg });
      }

      // ── PARTY ITEM ────────────────────────────────────────
      const party = DungeonPartyManager.getPartyByPlayer(sender);
      if (!party || party.status !== 'active') return sock.sendMessage(chatId, { text: '❌ No active dungeon!' }, { quoted: msg });

      const itemType = args[1]?.toLowerCase();
      if (itemType === 'hp' || itemType === 'health') {
        if (player.stats.hp <= 0) return sock.sendMessage(chatId, { text: '❌ You are dead! Use /dungeon item revive first.' }, { quoted: msg });
        const used = party.sharedItems?.healthPotionsUsed || 0;
        if (used >= 5) return sock.sendMessage(chatId, { text: `❌ Max 5 HP potions per dungeon! (Used: ${used}/5)` }, { quoted: msg });
        if (!DungeonPartyManager.useItem(party.id, 'healthPotions', 1)) return sock.sendMessage(chatId, { text: '❌ No HP Potions in party inventory!' }, { quoted: msg });
        if (!party.sharedItems.healthPotionsUsed) party.sharedItems.healthPotionsUsed = 0;
        party.sharedItems.healthPotionsUsed++;
        const heal = Math.floor(player.stats.maxHp * 0.5);
        player.stats.hp = Math.min(_effMax(player), player.stats.hp + heal);
        saveDatabase();
        return sock.sendMessage(chatId, { text: `🩹 *${player.name}* healed *+${heal} HP*!\n❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}\n🩹 Potions used: ${party.sharedItems.healthPotionsUsed}/5` }, { quoted: msg });
      }
      if (itemType === 'ep' || itemType === 'energy') {
        // Energy potions scrapped: energy is the skill resource and it does not
        // come back mid-fight at all (rank refill runs OUT of battle only).
        const RM = require('../../rpg/utils/RegenManager');
        const rank = player.awakenRank || 'E';
        return sock.sendMessage(chatId, {
          text: `❌ *Energy potions no longer exist.*\n` +
                `${player.energyColor || '💙'} ${player.energyType || 'Energy'} refills *outside* battle only (${RM.getEnergyRegenRate(rank)}/s at ${rank}-Rank).\n` +
                `Regen is paused inside this dungeon — that is by design.\n` +
                `${player.energyColor || '💙'} Now: ${player.stats.energy}/${player.stats.maxEnergy}`
        }, { quoted: msg });
      }
      if (itemType === 'revive') {
        if (player.stats.hp > 0) return sock.sendMessage(chatId, { text: '❌ You are not dead!' }, { quoted: msg });
        const rUsed = party.sharedItems?.reviveTokensUsed || 0;
        if (rUsed >= 1) return sock.sendMessage(chatId, { text: '❌ Only 1 revive token allowed per dungeon!' }, { quoted: msg });
        if (!DungeonPartyManager.useItem(party.id, 'reviveTokens', 1)) return sock.sendMessage(chatId, { text: '❌ No Revive Tokens in party inventory!' }, { quoted: msg });
        if (!party.sharedItems.reviveTokensUsed) party.sharedItems.reviveTokensUsed = 0;
        party.sharedItems.reviveTokensUsed++;
        player.stats.hp     = Math.floor(_effMax(player) * 0.3);
        player.stats.energy = Math.floor(player.stats.maxEnergy * 0.3);
        saveDatabase();
        return sock.sendMessage(chatId, { text: `🎫 *${player.name}* has been REVIVED!\n❤️ ${player.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(player);}catch(e){return player.stats.maxHp;}})()}` }, { quoted: msg });
      }
      return sock.sendMessage(chatId, { text: '❌ Usage: /dungeon item [hp/energy/revive]' }, { quoted: msg });
    }

    // Default
    return sock.sendMessage(chatId, { text: '❌ Unknown command! /dungeon help' }, { quoted: msg });
  }
};

// ── DUNGEON ATTACK PATTERN INTEGRATION ────────────────────────────────────────
// This block is appended and handled by checking args[1] BEFORE the generic attack block.
// In the main execute function, /dungeon attack <number> is caught first.
// The original attack handler already works for /dungeon attack (no number).
// This is a modular addition — the AttackPatternDB is required inline.

// ── Party-defeat / completion helpers (safety stubs) ─────────────────────────
// These were previously referenced but never defined, causing every party
// attack kill to crash. They are now defined as no-op-safe wrappers that
// still credit rewards and finish the dungeon.
// Push #88z: boss floors queue [elite, elite, boss]; pop the next one instead of
// opening the floor. Returns the new monster or null when the floor is done.
function _dngQueueNext(dungeon) {
  try {
    if (!dungeon || !Array.isArray(dungeon.floorQueue) || !dungeon.floorQueue.length) return null;
    const next = dungeon.floorQueue.shift();
    if (!next) return null;
    dungeon.currentMonster = next;
    dungeon.turn = 1;
    dungeon.awaitingAdvance = false;
    return next;
  } catch (e) { return null; }
}

async function handleMonsterDefeat(sock, chatId, party, monster, dungeon, db, saveDatabase, msg, sender, log) {
  try {
    const DungeonManager = require('../../rpg/dungeons/DungeonManager');
    const DungeonPartyManager = require('../../rpg/dungeons/DungeonPartyManager');
    const BarSystem = require('../../rpg/utils/BarSystem');
    const player = db.users[sender];
    if (!player) return;
    const dPro = UI.isPro(player);
    try { const _df = require('../../rpg/utils/DomainSystem').ownerFell(dungeon, monster, (party && party.members || []).map(x => db.users[x && x.id ? x.id : x]).filter(Boolean)); if (_df) log += `\n${_df}\n`; } catch (e) {} // Push #96h-z20
    const FRAME = dPro ? UI.PRO_BAR : UI.FREE_BAR;
    dungeon.monstersDefeated = (dungeon.monstersDefeated || 0) + 1;
    const _nextQ = _dngQueueNext(dungeon); // Push #88z: elites → boss on boss floors
    if (!_nextQ) dungeon.awaitingAdvance = true;
    dungeon.totalMonsters   = (dungeon.totalMonsters || 0) + 1;
    dungeon.floorsCleared   = dungeon.floorsCleared || [];
    if (!dungeon.floorsCleared.includes(dungeon.currentFloor)) {
      dungeon.floorsCleared.push(dungeon.currentFloor);
    }

    // Award Guild Points for Guild War to party members
    try {
      party.members.forEach(m => {
        const memberId = typeof m === 'object' ? m.id : m;
        require('../../rpg/utils/WeeklyGuildWar').addGP(db, memberId, 5, saveDatabase);
      });
    } catch(e) {}
    saveDatabase();

    // ── Quest tracking for party kill ─────────────────────────────────
    try {
      const { trackAndNotify } = require('../../rpg/utils/QuestDispatcher');
      const kn = trackAndNotify(player, 'kill', 1, sock, sender, chatId);
      if (kn) log += '\n' + kn;
      if (dungeon.currentFloor % 5 === 0) {
        const bn = trackAndNotify(player, 'boss', 1, sock, sender, chatId); try { if (!player.stats_history) player.stats_history = {}; player.stats_history.bossesDefeated = (player.stats_history.bossesDefeated || 0) + 1; player.bossesDefeated = (player.bossesDefeated || 0) + 1; } catch (e) {} // Push #102f (BUG-053)
        if (bn) log += '\n' + bn;
      }
      const fn = trackAndNotify(player, 'floor', dungeon.currentFloor, sock, sender);
      if (fn) log += '\n' + fn;
      if (dungeon.currentFloor === dungeon.maxFloors) {
        const cn = trackAndNotify(player, 'clear', 1, sock, sender, chatId);
        if (cn) log += '\n' + cn;
      }
      const dn = trackAndNotify(player, 'dungeon', 1, sock, sender, chatId);
      if (dn) log += '\n' + dn;
    } catch(e) {}

    let txt = log;
    txt += `\n${FRAME}\n`;
    txt += dPro ? `💀 *${monster.name}* has been defeated! 💎\n` : `💀 *${monster.name}* has been defeated!\n`;
    txt += `${FRAME}\n`;
    txt += `📊 Floor ${dungeon.currentFloor}/${dungeon.maxFloors} | Defeated: ${dungeon.monstersDefeated}\n\n`;
    if (_nextQ) {
      txt += `${_nextQ.isBoss ? '👹' : '🛡️'} *${_nextQ.name}* steps forward! [Lv.${_nextQ.level}]${_nextQ.isBoss ? ' 🔴 BOSS' : ' ⚜️ ELITE'}\n❤️ ${_nextQ.stats.hp}/${(()=>{try{return require('../../rpg/utils/GearSystem').effectiveMaxHp(_nextQ);}catch(e){return _nextQ.stats.maxHp;}})()} · ⚔️ ${_nextQ.stats.atk} · 🛡️ ${_nextQ.stats.def} · 💨 ${_nextQ.stats.speed}\n\n`;
    } else if (DungeonManager.isBossFloor(dungeon.currentFloor)) {
      txt += `👹 *BOSS FLOOR CLEARED!* Bonus rewards earned.\n\n`;
    }
    txt += `👥 *Party:*\n`;
    party.members.forEach(m => {
      const mp = db.users[m.id];
      if (!mp) return;
      txt += `${mp.stats.hp > 0 ? '⚔️' : '💀'} *${m.name}* — ${BarSystem.getHPBar(mp.stats.hp, _effMax(mp), require('../../rpg/utils/UnifiedCombat').isPro(mp))} ${mp.stats.hp}/${_effMax(mp)}\n`;
    });
    txt += _nextQ ? `\n${FRAME}\n/dungeon attack — keep fighting` : `\n${FRAME}\n/dungeon advance — next floor\n/dungeon leave   — exit & keep rewards`;
    txt += dPro ? `\n${UI.PRO_MINI}\n💎 *PRO DELVER* — floor ${dungeon.currentFloor}/${dungeon.maxFloors} · ${dungeon.monstersDefeated} slain` : `\n${UI.upsell()}`;
    await sock.sendMessage(chatId, { text: txt }, { quoted: msg });
  } catch (e) {
    console.error('handleMonsterDefeat error:', e.message);
    try { await sock.sendMessage(chatId, { text: log || '✅ Monster defeated!' }, { quoted: msg }); } catch(_){}
  }
}

async function handlePlayerDeath(sock, chatId, party, dungeon, db, saveDatabase, msg, sender, log) {
  try { require('../../rpg/utils/CombatReset').clearParty(db, [sender]); } catch (e) {} // Push #96h-z20: a fallen hunter leaves every buff/debuff behind
  try {
    const player = db.users[sender];
    if (!player) return;
    const FRAME = UI.isPro(player) ? UI.PRO_BAR : UI.FREE_BAR;
    player.stats.hp = 1;
    saveDatabase();
    await sock.sendMessage(chatId, {
      text: (log || '') + `\n${FRAME}\n💀 *${player.name} was defeated!*\nAuto-revived with 1 HP. /use to heal.\n${FRAME}`
    }, { quoted: msg });
  } catch (e) { console.error('handlePlayerDeath:', e.message); }
}

async function handleDungeonComplete(sock, chatId, party, db, saveDatabase, msg) {
  try {
    try { require('../../rpg/utils/CombatReset').clearParty(db, party.members); } catch (e) {} // Push #92
    const DungeonManager = require('../../rpg/dungeons/DungeonManager');
    const cPro = (party.members || []).some(m => { try { return UI.isPro(db.users[m.id]); } catch (e) { return false; } });
    const FRAME = cPro ? UI.PRO_BAR : UI.FREE_BAR;
    party.status = 'complete';
    let totalNexus = 0, totalCrystals = 0;
    for (const m of party.members) {
      const p = db.users[m.id];
      if (!p) continue;
      p.gold = (p.gold || 0) + 25000;
      p.manaCrystals = (p.manaCrystals || 0) + 50;
      totalNexus += 25000;
      totalCrystals += 50;
    }
    saveDatabase();
    await sock.sendMessage(chatId, {
      text: `${FRAME}\n🏆 *DUNGEON COMPLETE!*${cPro ? ' 💎' : ''}\n${FRAME}\nAll ${party.members.length} hunters survived.\n\n💠 +${totalNexus.toLocaleString()} 💠 (split)\n💎 +${totalCrystals} Mana Stones (split)\n${FRAME}`
    }, { quoted: msg });
  } catch (e) { console.error('handleDungeonComplete:', e.message); }
}

async function handleDungeonExit(sock, chatId, party, db, saveDatabase, msg, sender, fled) {
  try {
    try { require('../../rpg/utils/CombatReset').clearParty(db, party.members); } catch (e) {} // Push #92
    party.status = 'disbanded';
    saveDatabase();
    await sock.sendMessage(chatId, {
      text: fled
        ? `🏃 *${db.users[sender]?.name || 'A member'} fled the dungeon!*`
        : `🚪 *Dungeon ended.* All members returned safely.`
    }, { quoted: msg });
  } catch (e) { console.error('handleDungeonExit:', e.message); }
}
