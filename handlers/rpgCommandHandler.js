const fs = require('fs');
const _failoverHome = new Map(); // Push #102e: chatId -> { key, at } the bot a group chose before a failover stand-in
const path = require('path');
const PlayerMigration = require('../rpg/utils/PlayerMigration');
const AutoRedirect = require('../rpg/utils/AutoRedirect');
const { OWNER_JID, stripDevice } = require('../utils/constants');
const Mod = require('../rpg/utils/ModerationUtils');

const BotPersonality = require('../commands/rpg/botpersonality');
const personalityCmds = {
  start:      BotPersonality.start,
  switch:     BotPersonality.switchBot,
  hi:         BotPersonality.hi,
  setainame:  BotPersonality.setainame,
  bots:       BotPersonality.bots,
  stopbot:    BotPersonality.stopbot,
};

const Utility = require('../commands/rpg/utility');
const utilityCmds = {
  imagine:    Utility.imagine,
  yt:         Utility.yt,
  tt:         Utility.tt,
  tiktok:     Utility.tt,
  math:       Utility.math,
  search:     Utility.search,
};

const CCTVManager = require('../bots/CCTVManager');
const { awardCommandXP } = require('../rpg/utils/SilentXP');
const cctvCmds = {
  cctv:         CCTVManager.cctv,
  statusreport: CCTVManager.statusreport,
};

const CHUNK_SIZE = 3500;

async function sendChunked(sock, chatId, text, options = {}) {
  // Push #28: never emit blank text bubbles.
  if (text === undefined || text === null || !String(text).trim()) return;
  const cleanOptions = { ...options };
  delete cleanOptions.text;

  if (!text || text.length <= CHUNK_SIZE) {
    try {
      return await sock.sendMessage(chatId, { text, ...cleanOptions });
    } catch (e) {
      delete cleanOptions.quoted;
      return await sock.sendMessage(chatId, { text, ...cleanOptions });
    }
  }

  const parts = [];
  let remaining = text;
  while (remaining.length > CHUNK_SIZE) {
    let splitAt = remaining.lastIndexOf('\n\n', CHUNK_SIZE);
    if (splitAt < CHUNK_SIZE * 0.5) splitAt = remaining.lastIndexOf('\n', CHUNK_SIZE);
    if (splitAt <= 0) splitAt = CHUNK_SIZE;
    parts.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining.length) parts.push(remaining);

  for (let i = 0; i < parts.length; i++) {
    const isFirst = i === 0;
    try {
      await sock.sendMessage(chatId, {
        ...cleanOptions,
        text: parts[i] + (parts.length > 1 ? `\n_(${i+1}/${parts.length})_` : ''),
        ...(isFirst ? options.quoted ? { quoted: options.quoted } : {} : {})
      });
    } catch (e) {
      delete cleanOptions.quoted;
      await sock.sendMessage(chatId, {
        ...cleanOptions,
        text: parts[i] + (parts.length > 1 ? `\n_(${i+1}/${parts.length})_` : ''),
      });
    }
    if (i < parts.length - 1) await new Promise(r => setTimeout(r, 600));
  }
}

const commands = {};
// Push #88k: "moderation commands" = anything that gates on mod/owner rights
// (or is tagged category mod/admin). A /silence'd mod may use ONLY these.
const MOD_CMDS = new Set(['help', 'menu', 'mods', 'cooldowns', 'ban', 'unban', 'banned', 'mute', 'unmute', 'warn', 'kick', 'hakai']);

const rpgPath = path.join(__dirname, '..', 'commands', 'rpg');
fs.readdirSync(rpgPath).forEach(file => {
  if (!file.endsWith('.js') || file.includes('backup') || file.includes('original') || file.endsWith('.bak')) return;
  const commandName = file.replace('.js', '');
  try {
    const mod = require(path.join(rpgPath, file));
    if (!mod || typeof mod !== 'object') {
      console.log(`⏭️ Skipped non-command module: ${commandName}`);
      return;
    }
    try {
      const _src = fs.readFileSync(path.join(rpgPath, file), 'utf8');
      const _isMod = /!\s*Perms\.(isBotMod|isBotOwner|canBan|canMute|canUseAdminCommand|canManageMods|canAccessDM)\(/.test(_src) || /category:\s*'(mod|admin)'/.test(_src) || /OWNER ONLY|MODS ONLY|Mods \/ Owners only|mod permissions/i.test(_src);
      if (_isMod) { MOD_CMDS.add(commandName); if (mod && mod.name) MOD_CMDS.add(String(mod.name).toLowerCase()); if (mod && Array.isArray(mod.aliases)) for (const a of mod.aliases) MOD_CMDS.add(String(a).toLowerCase()); }
    } catch (e) {}
    if (mod.name && typeof mod.execute === 'function') {
      commands[commandName] = mod;
      if (mod.name.toLowerCase() !== commandName) {
        commands[mod.name.toLowerCase()] = mod;
      }
      console.log(`✅ Loaded RPG command: ${commandName}${mod.name.toLowerCase() !== commandName ? ` (as ${mod.name})` : ''}`);
      return;
    }
    const values = Object.values(mod).filter(v => v && typeof v === 'object');
    const allAreCommands = values.length > 0 && values.every(
      v => v.name && typeof v.execute === 'function'
    );
    if (allAreCommands) {
      let count = 0;
      for (const sub of values) {
        const subName = sub.name.toLowerCase();
        commands[subName] = sub;
        count++;
      }
      console.log(`✅ Loaded RPG command bundle: ${commandName} (${count} commands: ${values.map(v => v.name).join(', ')})`);
      return;
    }
    console.log(`⏭️ Skipped non-command module: ${commandName}`);
  } catch (error) {
    console.error(`❌ Failed to load RPG command ${commandName}:`, error.message);
  }
});

const adminPath = path.join(__dirname, '..', 'commands');
fs.readdirSync(adminPath).forEach(file => {
  const filePath = path.join(adminPath, file);
  if (fs.statSync(filePath).isDirectory()) return;
  if (file.endsWith('.js')) {
    const commandName = file.replace('.js', '');
    try {
      commands[commandName] = require(filePath);
      console.log(`✅ Loaded admin command: ${commandName}`);
    } catch (error) {
      console.error(`❌ Failed to load admin command ${commandName}:`, error.message);
    }
  }
});

console.log(`🎮 Total commands loaded: ${Object.keys(commands).length}`);

const GateCmds = require('../commands/rpg/gates');
const GateRaidCmd = require('../commands/rpg/gateraid');
const CaughtCmd = require('../commands/rpg/caught');
const gateCmds = {
  gate:          GateCmds.gate,
  gates:         GateCmds.gate,
  affiliate:     GateCmds.affiliate,
  setdungeon:    GateCmds.setdungeon,
  removedungeon: GateCmds.removedungeon,
  dungeons:      GateCmds.dungeons,
  gateraid:      GateRaidCmd,
  raid:          GateRaidCmd,
  gr:            GateRaidCmd,
  caught:        CaughtCmd,
  capturepet:    CaughtCmd,
  catchpet:      CaughtCmd,
};

const SetCmd = require('../commands/rpg/set');
const settingsCmds = {
  set:      SetCmd,
  settings: SetCmd,
  gcset:    SetCmd,
};
const CraftCmd   = require('../commands/rpg/craft');
const AwakenCmd  = require('../commands/rpg/awaken');
const AttacksCmd = require('../commands/rpg/attacks');
const ClassCmd   = require('../commands/rpg/class');
const progressCmds = {
  craft:    CraftCmd,
  forge:    CraftCmd,
  awaken:   AwakenCmd,
  ascend:   AwakenCmd,
  prestige: AwakenCmd,
  attacks:  AttacksCmd,
  attack:   AttacksCmd,
  ap:       AttacksCmd,
  patterns: AttacksCmd,
  class:    ClassCmd,
  myclass:  ClassCmd,
  cls:      ClassCmd,
};

Object.assign(commands, personalityCmds, utilityCmds, cctvCmds, gateCmds, progressCmds, settingsCmds);

const setserf    = require('../commands/rpg/setserf');
const approveserf = require('../commands/rpg/approveserf');
commands.setserf     = setserf;
commands.approveserf = approveserf;
commands.serf        = setserf;
commands.approve     = approveserf;

console.log(`🤖 Personality commands registered: ${Object.keys(personalityCmds).join(', ')}`);
console.log(`🛠️  Utility commands registered: ${Object.keys(utilityCmds).join(', ')}`);
console.log(`📹 CCTV commands registered: ${Object.keys(cctvCmds).join(', ')}`);
console.log(`🚪 Gate commands registered: ${Object.keys(gateCmds).join(', ')}`);
console.log(`⚒️  Progress commands registered: ${Object.keys(progressCmds).join(', ')}`);
console.log(`⚙️  Settings commands registered: ${Object.keys(settingsCmds).join(', ')}`);
console.log(`⚓ Serf commands registered: /setserf, /approveserf`);

const ALIASES = {
  'p':           'profile',
  'q':           'quote',
  'stat':        'stats',
  'artifacts':   'artifact',
  'inv':         'inventory',
  'h':           'help',
  'remove':      'kick',
  'del':         'delete',
  'pc':          'procoin',
  'addpc':       'procoin',
  'addprocoin':  'procoin',
  'wallet':      'balance',
  'bal':         'balance',
  'spawn':       'artifactspawn',
  'groupstatus': 'spawnstatus',
  'gstatus':     'spawnstatus',
  'read':        'scroll',
  'scrolls':     'scroll',
};

const NO_ADMIN_REQUIRED = new Set([
  'register','profile','stats','inventory','inv','help','achievements',
  'daily','find','gear','friend','leaderboard','pm','botid'
]);

for (const [cmdName, cmd] of Object.entries(commands)) {
  if (!cmd || typeof cmd !== 'object') continue;
  if (Array.isArray(cmd.aliases)) {
    cmd.aliases.forEach(alias => {
      // Push #47: a REAL command must never be shadowed by another command's
      // alias. skill.js declares aliases:['skills',…], which mapped /skills to
      // /skill and made commands/rpg/skills.js (the loadout manager: swap,
      // upgrade, info, locked, passives) unreachable.
      if (commands[alias]) return;
      if (!ALIASES[alias]) ALIASES[alias] = cmdName;
    });
  }
}

function cleanJid(jid) {
  if (!jid) return '';
  const str = String(jid).trim();
  const domain = str.endsWith('@g.us') ? '@g.us' : str.endsWith('@lid') ? '@lid' : '@s.whatsapp.net';
  const bare = str.split('@')[0].split(':')[0];
  return bare ? `${bare}${domain}` : str;
}

module.exports = async (sock, msg, messageText, config, getDatabase, saveDatabase) => {
  const chatId = cleanJid(msg.key.remoteJid);

  const OfflineBackupManager = require('../rpg/utils/OfflineBackupManager');
  if (OfflineBackupManager.isLockdown()) {
    return sock.sendMessage(
      chatId,
      {
        text: OfflineBackupManager.getLockdownMessage()
      },
      { quoted: msg }
    );
  }

  let args = messageText.slice(config.prefix.length).trim().split(/ +/);
  const commandName = args.shift()?.toLowerCase();

  const isGroup = msg.key.remoteJid?.endsWith('@g.us');

  const contextInfo =
    msg.message?.extendedTextMessage?.contextInfo ||
    msg.message?.imageMessage?.contextInfo ||
    msg.message?.videoMessage?.contextInfo ||
    msg.message?.documentMessage?.contextInfo ||
    msg.message?.stickerMessage?.contextInfo ||
    msg.message?.buttonsResponseMessage?.contextInfo ||
    msg.message?.listResponseMessage?.contextInfo;

  const rawSender = isGroup
    ? (msg.key.participant || msg.participant || contextInfo?.participant || msg.key.remoteJid)
    : msg.key.remoteJid;

  let sender = cleanJid(rawSender);
  // Push #96h-z20: ONE record per hunter. Baileys hands us a sender as @lid in LID-mode groups and as the
  // phone number elsewhere; if the registered row lives under the OTHER form, resolve to it — otherwise items,
  // party/raid state, transfers and AFK flags split across two ghost records.
  try {
    const _db0 = getDatabase();
    if (_db0 && _db0.users) {
      const _alt = cleanJid(msg.key?.participantAlt || msg.key?.remoteJidAlt || '');
      const _bare = sender.split('@')[0];
      const _mapped = _db0.lidMap && _db0.lidMap[_bare];
      const _cands = [_alt, _bare + '@s.whatsapp.net', _bare + '@lid', _mapped && `${_mapped}@s.whatsapp.net`, _mapped && `${_mapped}@lid`].filter(Boolean);
      const _hit = _cands.find(k => k !== sender && _db0.users[k]);
      if (_hit && !_db0.users[sender]) sender = _hit;
      // Both forms registered (a ghost twin was created before this fix): play the REAL one — higher level,
      // then the older row — so progress never splits again.
      else if (_hit && _db0.users[sender]) { const a = _db0.users[sender], b = _db0.users[_hit]; const _age = (u) => Number(u.registeredAt || u.createdAt || u.joinedAt) || Infinity; if ((b.level || 0) > (a.level || 0) || ((b.level || 0) === (a.level || 0) && _age(b) < _age(a))) sender = _hit; }
    }
  } catch (e) {}

  const isValidSender = isGroup
    ? !!sender
    : (sender?.endsWith('@s.whatsapp.net') || sender?.endsWith('@lid'));

  if (!isValidSender) {
    console.log(`⚠️ Invalid sender format: ${sender} in chat ${chatId}`);
    return;
  }

  // Private, owner-only preview; bypass generic XP and normal player progression.
  if (commandName === 'astrapreview') {
    return require('../rpg/story/OwnerPreview').handle(sock, msg, args, getDatabase, saveDatabase, sender);
  }

  if (!commandName) {
    return sock.sendMessage(
      chatId,
      {
        text: `📜 *ASTRA RPG COMMAND MENU*\n\nType */help* to see all commands!\nType */start <botname>* to activate a bot personality!\nType */profile* to view your stats.`
      },
      { quoted: msg }
    );
  }

  // Push #47: the literal command name wins over any alias mapping.
  let resolvedCommand = (commandName && commands[commandName]) ? commandName : (ALIASES[commandName] || commandName);
  // Push #96h-h: in the EVENTS GC a plain /attack, /skill, /hit (…) IS the event attack.
  try {
    // Push #96h-z3: in the Events GC EVERYTHING is event-related — attack/cast/hunt → event attack, buff/heal → event buff,
    // domain → event domain, lb → /elb, profile/stats → event stats, use (potion) → heals event HP (handled in /use).
    if (chatId.endsWith('@g.us') && commands.event) {
      const _edb = getDatabase(); const ES = require('../rpg/utils/EventSystem');
      if (ES.isEventGC(_edb, chatId)) {
        const _c = String(commandName || '').toLowerCase();
        if (['attack', 'attacks', 'a', 'skill', 's', 'hit', 'strike', 'pk', 'cast', 'hunt', 'huntreply', 'fight', 'pvp', 'duel'].includes(_c)) { resolvedCommand = 'event'; args = ['attack', ...args]; }
        else if (['buff', 'heal', 'support', 'shield'].includes(_c)) { resolvedCommand = 'event'; args = ['buff', ...args]; }
        else if (['domain', 'domainexpansion', 'expand', 'de'].includes(_c)) { resolvedCommand = 'event'; args = ['domain', ...args]; }
        else if (['lb', 'leaderboard', 'top', 'rank', 'ranking'].includes(_c) && commands.elb) { resolvedCommand = 'elb'; }
        else if (['stats', 'mystats', 'eprofile'].includes(_c) && commands.estats) { resolvedCommand = 'estats'; }
        else if (['grab', 'claim'].includes(_c)) { resolvedCommand = 'event'; args = ['grab', ...args]; }
      }
    }
    // Push #96h-z: other commands in the Events GC no longer break event-AFK (that blocked AFK hunters from raiding). Event actions auto-return you.
  } catch (e) {}
  console.log(`[COMMAND] ${resolvedCommand}${resolvedCommand !== commandName ? ` (alias: ${commandName})` : ''} | Sender: ${sender} | Chat: ${chatId}`);

  const db = getDatabase();
  try { require('../rpg/utils/CommandLog').record(db, { cmd: resolvedCommand, alias: commandName, args, sender, chatId, sock }); } catch (e) {} // 10-30 (owner): /ucmd — last 50 uses per command

  // ── Referral safety net: settle any pending Lv.3 payout for the sender ──
  // (Battle sites celebrate it loudly; this silent settle guarantees the
  // 10k Nexus can never be missed no matter where the level-up happened.)
  try {
    const _r = require('../rpg/utils/ReferralSystem').onLevelUp(db, db.users?.[sender]);
    if (_r) { try { saveDatabase(); } catch (e) {} }
  } catch (e) {}

  // ── Monthly referral contest: finalize on month rollover + announce ──
  try {
    const Ref = require('../rpg/utils/ReferralSystem');
    const fin = Ref.finalizeIfNewMonth(db);
    if (fin) {
      try { saveDatabase(); } catch (e) {}
      if (fin.winner) {
        const ann = [
          `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
          `👑 *MONTHLY TOP RECRUITER — ${fin.closedMonth}*`,
          `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
          ``,
          `🎉 Congratulations *${fin.winner.name}* — *${fin.count}* successful referrals!`,
          ``,
          `🎫 Reward: *Weekly Pro Card* (added to your cards — use /prostore use weekly when ready)`,
          ``,
          `🔗 New race is on! Share your code: /code`,
          `📊 Standings: /lb referrals`,
          `━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        ].join('\n');
        try {
          const MSM = require('../bots/MultiSocketManager');
          const all = MSM.getAllSockets ? MSM.getAllSockets() : {};
          const firstKey = Object.keys(all).find(k => all[k]?.user?.id);
          const bsock = (firstKey && all[firstKey]) || sock;
          const gcs = Object.keys(db.registeredGCs || {});
          for (const gc of gcs.slice(0, 20)) {
            try { await bsock.sendMessage(gc, { text: ann }); } catch (e) {}
          }
          if (!gcs.includes(chatId)) { try { await sock.sendMessage(chatId, { text: ann }); } catch (e) {} }
        } catch (e) {}
      }
    }
  } catch (e) {}

  const Perms = require('../utils/permissions');
  let _isSiblingBot = false; try { const MSM = require('../bots/MultiSocketManager'); _isSiblingBot = [sender, msg.key?.participant, msg.participant].some(f => f && MSM.isOwnBotNumber(String(f).split(':')[0].split('@')[0])); } catch (e) {} // Push #96b
  const isPrivilegedUser = Perms.isBotOwner(db, sender) || Perms.isBotMod(db, sender);
  // Push #96h-z5: the Events GC is for the raid ONLY — every non-event command is refused there (owners/mods keep their tools).
  try {
    if (chatId.endsWith('@g.us') && !isPrivilegedUser) {
      const ES = require('../rpg/utils/EventSystem');
      if (ES.isEventGC(db, chatId)) {
        const EVENT_OK = new Set(['event', 'jeju', 'ea', 'e', 'elb', 'eventlb', 'eventleaderboard', 'etop', 'estats', 'eventstats', 'eprofile', 'eventprofile', 'ejoin', 'eshop', 'epoints', 'einfo', 'eventafk', 'eafk', 'use', 'skills', 'skill', 'attacks', 'attackpattern', 'attackpatterns', 'help', 'menu', 'register', 'link', 'sub', 'ping', 'rules']);
        let _isWord = false; try { _isWord = !!require('../rpg/utils/ShadowArmy').ownerOfWord(getDatabase(), sender, commandName); } catch (e) {} // Push #96h-z19: your supplication word works on the island
        if (!_isWord && !EVENT_OK.has(String(resolvedCommand || '').toLowerCase()) && !EVENT_OK.has(String(commandName || '').toLowerCase())) {
          await sock.sendMessage(chatId, { text: `🏝️ *Events GC is for the Jeju Island Raid only.* Use */${commandName}* in the main GC.\nHere: /attack · /cast · /heal · /domain · /grab · /estats · /elb · /eshop · /eventafk`, mentions: [sender] }, { quoted: msg });
          return;
        }
      }
    }
  } catch (e) {}
  const _modExempt = isPrivilegedUser || _isSiblingBot; // moderation (anti-link / slowmode / spam) never targets our own bots

  // Push #88k: a /silence'd mod may only run moderation commands.
  try {
    const _sil = require('../commands/rpg/silence').getSilence(db, sender);
    if (_sil && !Perms.isBotOwner(db, sender) && !MOD_CMDS.has(commandName) && !MOD_CMDS.has(resolvedCommand)) {
      const left = _sil.endsAt ? require('../commands/rpg/silence').fmtDur(_sil.endsAt - Date.now()) : 'until an owner lifts it';
      return sock.sendMessage(chatId, { text: `🤫 *YOU ARE SILENCED*\n━━━━━━━━━━━━━━━━━━━━━━\n📝 Reason: ${_sil.reason || '—'}\n⏳ Remaining: ${left}\n\n_Only moderation commands are available to you right now._` }, { quoted: msg });
    }
  } catch (e) {}

  // /start is MODS + OWNERS ONLY (group admins and Pro users included in the block).
  if ((commandName === 'start' || resolvedCommand === 'start') && !isPrivilegedUser) {
    return sock.sendMessage(chatId, { text: '\u274C Only bot mods and the owner can use /start.' }, { quoted: msg });
  }

  // ── DM Command Access Control (Owner/Co-Owner/Mods only; mods limited to Mod commands, owner ungated) ──
  const MOD_DM_COMMANDS = new Set([
    'killspawn', 'spawnstatus', 'spawnsstatus', 'gstatus', 'groupstatus',
    'cctv', 'statusreport', 'botid', 'disable', 'enable', 'restart',
    'maintenance', 'banned', 'ban', 'unban', 'mute', 'unmute',
    'setgroup', 'setgc', 'ssub', 'renew', 'allowgc', 'groupinfo',
    'setdungeon', 'removedungeon', 'dungeons', 'set', 'settings', 'gcset',
    'help', 'menu', 'reset', 'start', 'switch', 'stop', 'stopbot',
    'bots', 'hi', 'setainame', 'promotedm', 'demotedm', 'profaq', 'botstats', 'clearactivebots',
    'announce', 'globalannounce', 'broadcast', 'tagall',
    'joingc', 'leavegc', 'gclist', 'gcsweep', 'groupguard'
  ]);

  const isDM = !chatId.endsWith('@g.us');

  // ── Push #68: /wageyes <guildId> <memberBare> | /wageno — guild-master
  // wage-approval buttons (the DM list buttons deliver their row-id as plain
  // text). Resolved BEFORE the DM command gate: a pro guild master is a
  // regular player for DM rules, so the approval tap must not be swallowed.
  // Non-matching taps (stale buttons) are swallowed silently — never
  // fall through to the dispatcher.
  if (isDM && (commandName === 'wageyes' || commandName === 'wageno')) {
    try {
      const CM = require('../rpg/utils/GuildContractManager');
      const wparts = messageText.slice(config.prefix.length).trim().split(/\s+/);
      const wres = CM.tryResolveApprovalBySender(db, sender, commandName === 'wageyes', saveDatabase, wparts[1] || '', wparts[2] || '');
      if (wres.handled) {
        return sock.sendMessage(chatId, { text: wres.result }, { quoted: msg });
      }
    } catch (e) { console.error('wage approval error:', e.message); }
    return;
  }

  // Push #95: instance dungeons, daily boxes and the domain/job cards live in
  // DM for every REGISTERED hunter (the rest of the RPG stays group-only).
  const PLAYER_DM_COMMANDS = new Set(['instance', 'inst', 'jobquest', 'box', 'dailybox', 'domain', 'expand', 'domainexpansion', 'job', 'jobs', 'profession', 'use']);
  const _playerDmOk = isDM && !!(db.users && db.users[sender]) && (PLAYER_DM_COMMANDS.has(commandName) || PLAYER_DM_COMMANDS.has(resolvedCommand));
  if (isDM && !_playerDmOk) {
    if (!isPrivilegedUser) {
      return sock.sendMessage(
        chatId,
        {
          text: `🚫 *COMMANDS DISABLED IN DM*\n\nBot commands can only be used in authorized group chats.\nJoin an official RPG group to play!`
        },
        { quoted: msg }
      );
    }

    // Batch-23: the owner bypasses the DM command list (owner commands work
    // everywhere); mods stay restricted to MOD_DM_COMMANDS.
    if (!Perms.isBotOwner(db, sender) && !MOD_DM_COMMANDS.has(commandName) && !MOD_DM_COMMANDS.has(resolvedCommand)) {
      return sock.sendMessage(
        chatId,
        {
          text: `🚫 *PLAYER COMMANDS DISABLED IN DM*\n\nRegular RPG commands (/profile, /daily, /pass, /dungeon, /casino, etc.) can only be used in group chats!\n\n_DM is reserved exclusively for Mod commands (/killspawn, /groupstatus, etc.)._`
        },
        { quoted: msg }
      );
    }
  }
  const { applyPassiveRegen } = require('../rpg/utils/RegenManager');
  if (db?.users?.[sender]) {
    const player = db.users?.[sender];
    applyPassiveRegen(player, db);
    // Push #96h-t: class awakening safety net — a hunter past the XP threshold with no class gets one now.
    try { if (!player.class) { const r = require('../rpg/utils/ClassSystem').tryClassAwaken(player, sock, chatId); if (r) saveDatabase(); } } catch (e) {}
    // Push #88f: lapsed Pro → strip every perk before anything reads them.
    try { if (require('../rpg/utils/ProGuard').enforce(player).stripped) saveDatabase(); } catch (e) {}
    // Push #95: hunters already past Lv.20 when domains arrived awaken theirs on their next command (DM for Pro, GC otherwise).
    try { const DS = require('../rpg/utils/DomainSystem'); if ((player.level || 1) >= 20 && !DS.has(player)) { DS.onLevelUp(player, sock, chatId); saveDatabase(); } } catch (e) {}
    // Push #88f: HP can never sit above the CURRENT effective max (a lapsed
    // pet "Last Gift" / removed gear used to leave 867/811 on the card).
    try { if (player && player.stats) { const _em = require('../rpg/utils/GearSystem').effectiveMaxHp(player); if ((player.stats.hp || 0) > _em) player.stats.hp = _em; } } catch (e) {}
    // Push #103b: rank-locked skills — the moment the live Hunter Rank reaches B/A/S the rune stone is handed
    // over (announced once); a rank change also re-syncs the bar so rank-guarded skills open/close.
    try {
      if (player.class) {
        const SR = require('../rpg/utils/SkillRunes'); const r = SR.syncRank(player);
        if (r.stones.length || r.changed) { try { require('../rpg/utils/SkillCatalog').syncPlayerSkills(player); } catch (e) {} saveDatabase(); }
        if (r.stones.length) {
          const names = r.stones.map(x => `*${x.entry.name}* (${x.entry.rankReq}-Rank)`).join(', ');
          const txt = `🏅 *${r.rank}-RANK RUNE${r.stones.length > 1 ? 'S' : ''} AWAKENED* — ${player.name || 'Hunter'}\n🪨 ${names} dropped into your bag.\n➜ \`/rune use all\` to learn. Rank skills only answer while you HOLD the rank.`;
          // announce in the chat the hunter is using (group or DM) — no DM routing needed for a one-liner
          try { await sock.sendMessage(chatId, { text: txt }); } catch (e) {}
        }
      }
    } catch (e) {}

    const isPro = !!((player.isPro || player.proStatus) && player.proExpiresAt && player.proExpiresAt > Date.now());

    if (isPro) {
      // Custom-emoji reacts must be real emoji — arbitrary stored text can
      // render as a blank bubble on some clients, so validate before reacting.
      // (Permissive here so old-but-fine values keep working; /setcustom now
      // enforces a single emoji for all new values.)
      const _ce = player.customEmoji;
      let _ceOk = false;
      try {
        _ceOk = typeof _ce === 'string' && !!_ce && /\p{Extended_Pictographic}/u.test(_ce) &&
          [...new Intl.Segmenter().segment(_ce)].length <= 2;
      } catch (e) { _ceOk = false; }
      if (_ceOk) {
        try {
          sock.sendMessage(chatId, { react: { text: _ce, key: msg.key } }).catch(() => {});
        } catch (_) {}
      }

      // Random 25% chance for 🌟 star reaction (triggers 100% /aurafarm for the next 5s!)
      // — but NEVER while the aura-farm cooldown is still running (a star you
      // can't use is just noise).
      const _farmOnCd = (Date.now() - (player.cooldowns?.auraFarm || 0)) < (5 * 60 * 60 * 1000);
      if (!_farmOnCd && Math.random() < 0.25) {
        player.auraFarmBoostUntil = Date.now() + 5000;
        try {
          sock.sendMessage(chatId, { react: { text: '🌟', key: msg.key } }).catch(() => {});
          setTimeout(() => {
            sock.sendMessage(chatId, { react: { text: '', key: msg.key } }).catch(() => {});
          }, 2000);
        } catch (_) {}
      }
    }
  }
  const OWNER_ID = OWNER_JID;
  const isOwner = sender === OWNER_ID;

  if (!db.antiLinkStrikes) db.antiLinkStrikes = {};

  if (!db.groupSettings) db.groupSettings = {};
  if (!db.groupSettings[chatId]) {
    db.groupSettings[chatId] = {
      antiLink: false,
      slowmode: 0
    };
    saveDatabase();
  }

  if (!db.afkUsers) db.afkUsers = {};

  // Push #101: exiled numbers are SILENT — no reply at all.
  try { if (db.exiles && Object.keys(db.exiles).length && require('../rpg/utils/Exile').isExiled(db, sender)) return; } catch (e) {}
  if (db.bannedUsers?.[Mod.bare(sender)]) {
    const rec = db.bannedUsers[Mod.bare(sender)] || db.bannedUsers[sender];
    const _youName = db.users?.[sender]?.name || ('@' + Mod.bare(sender));
    const _bannerName = rec.bannedBy ? (db.users?.[rec.bannedBy]?.name || ('@' + Mod.bare(rec.bannedBy))) : 'Unknown';
    const bannedBy = rec.bannedBy ? (_bannerName + ' (@' + Mod.bare(rec.bannedBy) + ')') : 'Unknown';
    const gmt = rec.bannedAtGMT || (rec.bannedAt ? new Date(rec.bannedAt).toUTCString() : 'Unknown');
    const gcName = rec.gcName || rec.gc || 'Unknown';
    return sock.sendMessage(
      chatId,
      {
        text:
          `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `🚫 *YOU ARE BANNED*\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `👤 You: ${_youName} (@${Mod.bare(sender)})\n` +
          `📝 Reason: ${rec.reason || 'No reason provided'}\n` +
          `👮 Banned by: ${bannedBy}\n` +
          `📍 GC: ${gcName}\n` +
          `🕒 Time (GMT): ${gmt}\n` +
          `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
          `_Contact a mod to appeal._`,
        mentions: [sender].concat(rec.bannedBy ? [rec.bannedBy] : [])
      },
      { quoted: msg }
    );
  }

  if (db.mutedUsers && db.mutedUsers[Mod.bare(sender)]) {
    const muteData = db.mutedUsers[Mod.bare(sender)];
    if (muteData.endsAt && Date.now() > muteData.endsAt) {
      delete db.mutedUsers[Mod.bare(sender)];
      saveDatabase();
    } else {
      return;
    }
  }

  if (chatId.endsWith('@g.us')) {
    const settings = db.groupSettings?.[chatId];

    // Push #96h-z18: anti-link / anti-mention moved to rpg/utils/GroupModeration (runs for EVERY group message in MultiSocketManager).
    if (settings?.slowmode && !_modExempt) {
      if (!db.userCooldowns) db.userCooldowns = {};

      const key = `${chatId}_${sender}`;
      const now = Date.now();
      const last = db.userCooldowns[key] || 0;

      const player = db.users?.[sender];
      const isPro = player && (player.isPro || player.proStatus) && player.proExpiresAt && player.proExpiresAt > now;
      const slowmodeMs = isPro ? Math.floor((settings.slowmode * 1000) * 0.5) : (settings.slowmode * 1000);

      if (now - last < slowmodeMs) {
        const remaining = Math.ceil((slowmodeMs - (now - last)) / 1000);
        return sock.sendMessage(chatId, {
          text: `⏳ Slowmode active.\nWait ${remaining}s between commands. Baka${isPro ? ' (🌟 PRO 50% Reduced Cooldown)' : ''}`
        }, { quoted: msg });
      }

      db.userCooldowns[key] = now;
      saveDatabase();
    }
  }

  if (chatId.endsWith('@g.us') && db.userCooldowns && Math.random() < 0.01) {
    const now = Date.now();
    let pruned = 0;
    for (const k of Object.keys(db.userCooldowns)) {
      if (now - (db.userCooldowns[k] || 0) > 60 * 60 * 1000) {
        delete db.userCooldowns[k];
        pruned++;
      }
    }
    if (pruned > 0) console.log(`🧹 Pruned ${pruned} stale userCooldown entries`);
  }

  if (!db.system) db.system = {};
  if (typeof db.system.maintenance !== 'boolean') {
    db.system.maintenance = false;
    saveDatabase();
  }
  if (
    db.system.maintenance &&
    !isPrivilegedUser &&
    commandName !== 'maintenance' &&
    commandName !== 'help'
  ) {
    return sock.sendMessage(
      chatId,
      {
        text:
          '🔧 *MAINTENANCE MODE: ON*\n\n' +
          '🚧 Non-mod commands will be silently ignored.\n' +
          'Mods/owners can still use all commands.',
      },
      { quoted: msg }
    );
  }

  if (db.users?.[sender]) {
    try {
      if (db.users?.[sender]) db.users[sender] = PlayerMigration.migratePlayer(db.users[sender]);
      saveDatabase();
    } catch (error) {
      console.error('⚠️ Migration error:', error);
    }
  }

  if (!db.disabledCommands) db.disabledCommands = [];

  if (commandName === 'disable' && isPrivilegedUser) {
    const target = args[0]?.toLowerCase();
    if (!target) {
      return sock.sendMessage(chatId, { text: '❌ Usage: /disable <command>' }, { quoted: msg });
    }

    if (!commands[target]) {
      return sock.sendMessage(chatId, { text: `❌ Command ${target} does not exist!` }, { quoted: msg });
    }

    if (db.disabledCommands.find(c => c.name === target)) {
      return sock.sendMessage(chatId, { text: `❌ Command ${target} is already disabled.` }, { quoted: msg });
    }

    db.disabledCommands.push({
      name: target,
      by: sender,
      byName: (db.users?.[sender]?.name) || null, // Push #97: the disabled-notice names the player, no tag
      timestamp: Date.now(),
    });
    saveDatabase();

    return sock.sendMessage(
      chatId,
      {
        text: `✅ Command *${target}* disabled by @${sender.split('@')[0]}`,
        mentions: [sender],
      },
      { quoted: msg }
    );
  }

  if (commandName === 'enable' && isPrivilegedUser) {
    const target = args[0]?.toLowerCase();
    if (!target) {
      return sock.sendMessage(chatId, { text: '❌ Usage: /enable <command>' }, { quoted: msg });
    }

    const index = db.disabledCommands.findIndex(c => c.name === target);
    if (index === -1) {
      return sock.sendMessage(chatId, { text: `❌ Command ${target} is not disabled.` }, { quoted: msg });
    }

    db.disabledCommands.splice(index, 1);
    saveDatabase();

    return sock.sendMessage(
      chatId,
      {
        text: `✅ Command *${target}* enabled by @${sender.split('@')[0]}`,
        mentions: [sender],
      },
      { quoted: msg }
    );
  }

  const disabled = db.disabledCommands.find(c => c.name === commandName) || db.disabledCommands.find(c => c.name === resolvedCommand);
  if (disabled) {
    // Push #97: name WHO disabled it (player name) — no tag.
    const _byName = (db.users?.[disabled.by]?.name) || (db.users?.[`${String(disabled.by || '').split('@')[0].split(':')[0]}@s.whatsapp.net`]?.name) || (disabled.byName) || String(disabled.by || 'a moderator').split('@')[0];
    return sock.sendMessage(chatId, { text: `❌ Command */${commandName}* is disabled by *${_byName}*.` }, { quoted: msg });
  }

  // Push #97: per-player command cooldown (5–50 s). Owners exempt, Pro −25%. Other players are unaffected.
  if (commands[resolvedCommand] && !msg._berserkAuto) {
    try {
      const CC = require('../rpg/utils/CommandCooldown');
      const _cd = CC.check(db, sender, resolvedCommand);
      if (_cd) {
        // Push #102f: every cooldown hit is a spam strike — 5 warnings, then a random 5–30 min mute (Pro max 15) per hit.
        let _sg = null;
        try {
          const SG = require('../rpg/utils/SpamGuard'); const _P = require('../utils/permissions');
          const _pl = db.users?.[sender]; let _pro = false; try { _pro = require('../rpg/utils/UI').isPro(_pl); } catch (e) {}
          _sg = SG.strike(db, sender, { chatId, pro: _pro, isOwner: _P.isBotOwner(db, sender), left: _cd.left });
          if (_sg) saveDatabase();
        } catch (e) {}
        if (_sg && _sg.mute) {
          // Push #103a (BUG-090): say WHO muted and WHY (players saw their messages vanish "muted by no one"), log it, and DM the reason via their serf.
          const _tag = `@${String(sender).split('@')[0].split(':')[0]}`;
          const _why = `🔇 ${_tag} *AUTO-MUTED ${_sg.minutes} MIN by ✦ 𝐀𝐬𝐭𝐫𝐚™ SpamGuard*\nReason: you used */${resolvedCommand}* while it was still on cooldown for you (${_cd.left}s left) — strike *${_sg.strikes}* this week (after ${require('../rpg/utils/SpamGuard').WARNINGS} warnings every hit mutes).\n${chatId.endsWith('@g.us') ? 'Everything you send in this group is deleted until it ends.' : 'I will ignore you until it ends.'}\n📊 /strikes — see your strikes · resets Sunday 00:00 WAT.`;
          try { console.log(`[SPAMGUARD] muted ${sender} ${_sg.minutes}m in ${chatId} (/${resolvedCommand}, strike ${_sg.strikes})`); } catch (e) {}
          try { require('../rpg/utils/SerfDM').sendSerfDM(sock, db, sender, { text: _why }).catch(() => {}); } catch (e) {}
          return sock.sendMessage(chatId, { text: _why, mentions: [sender] }, { quoted: msg });
        }
        const SGW = require('../rpg/utils/SpamGuard').WARNINGS;
        const _warn = _sg && _sg.warning ? `\n⚠️ Spam warning *${_sg.warning}/${SGW}* — after ${SGW}, every cooldown hit auto-mutes you for 1–10 min.` : '';
        return sock.sendMessage(chatId, { text: _cd.text + _warn }, { quoted: msg });
      }
    } catch (e) {}
  }

  // Push #87: Pro GC — members-only commands + /rob ban.
  if (chatId.endsWith('@g.us')) {
    try {
      const ProGC = require('../rpg/utils/ProGC');
      const blockTxt = ProGC.commandBlock(db, chatId, sender, resolvedCommand) || ProGC.commandBlock(db, chatId, sender, commandName);
      if (blockTxt) return sock.sendMessage(chatId, { text: blockTxt, mentions: [sender] }, { quoted: msg });
    } catch (e) {}
  }

  const PersonalityManager = require('../bots/PersonalityManager');
  let activeKey = chatId.endsWith('@g.us') ? PersonalityManager.getActiveBot(chatId) : null;

  if (chatId.endsWith('@g.us') && activeKey) {
    try {
      const MSM = require('../bots/MultiSocketManager');
      // Push #102e: STICKY BOT. A failover is a stand-in, not a switch — the moment the group's chosen bot is back
      // online it takes over again (players saw Jinx answer one /xp and Killua the next).
      const home = _failoverHome.get(chatId);
      if (home && home.key !== activeKey && MSM.getSocket(home.key)?.user?.id) {
        PersonalityManager.activateBot(chatId, home.key); activeKey = home.key; _failoverHome.delete(chatId);
        console.log(`🔁 ${home.key} is back — restored as the active bot in ${chatId}`);
      }
      const activeSock = MSM.getSocket(activeKey);
      const isOnline = !!(activeSock?.user?.id);
      if (!isOnline) {
        const failoverKey = MSM.getFirstOnlineSocketKey();
        if (failoverKey) {
          if (!_failoverHome.has(chatId)) _failoverHome.set(chatId, { key: activeKey, at: Date.now() });
          PersonalityManager.activateBot(chatId, failoverKey);
          activeKey = failoverKey;
          console.log(`🔄 Failover active bot in ${chatId} to online bot: ${failoverKey}`);
        }
      }
    } catch (e) {}
  }

  const BOOTSTRAP_COMMANDS = new Set([
    'start', 'starts', 'switch', 'stop', 'stopbot', 'bots', 'hi', 'setainame',
    'setgroup', 'setgc', 'ssub', 'renew', 'allowgc', 'groupinfo', 'groupstatus',
    'setdungeon', 'removedungeon', 'dungeons', 'set', 'settings', 'gcset',
    'help', 'menu', 'reset', 'spawnstatus', 'spawnsstatus', 'killspawn',
    'cctv', 'statusreport', 'botid', 'disable', 'enable', 'restart', 'clearactivebots'
  ]);

  // Push #96h-z10: GROUP GATE first — an un-/starts'ed, un-typed or un-subscribed group is DEAD SILENT for
  // everyone but an Owner (who still gets every command so they can /starts → /setgc → /ssub).
  const AstralGroups = require('../rpg/utils/AstralGroups');
  if (chatId.endsWith('@g.us')) {
    let _isOwner = false; try { _isOwner = require('../utils/permissions').isBotOwner(db, sender); } catch (e) {}
    const gate = AstralGroups.gate(db, chatId, Date.now(), { isOwner: _isOwner });
    if (!gate.allow) {
      if (gate.silent) return;
      if (gate.expired && !['sub', 'subscription', 'substatus'].includes(commandName) && !['sub', 'subscription', 'substatus'].includes(resolvedCommand)) return sock.sendMessage(chatId, { text: gate.msg }, { quoted: msg }); // #96h-t: /sub still readable when expired
    }
  }

  if (chatId.endsWith('@g.us') && !activeKey && !BOOTSTRAP_COMMANDS.has(commandName) && !BOOTSTRAP_COMMANDS.has(resolvedCommand)) {
    return sock.sendMessage(
      chatId,
      {
        text: `💤 *NO BOT ACTIVE IN THIS GROUP*\n\nBot commands require an active bot in this group chat.\nUse */start <botname>* to activate a bot personality!\n\n📋 Type */bots* to see available personalities.`
      },
      { quoted: msg }
    );
  }

  const adminOnlyCommands = ['disable', 'enable', 'maintenance', 'groupinfo'];
  
  if (!adminOnlyCommands.includes(commandName) && !isDM) {
    const redirectCheck = AutoRedirect.checkCommand(chatId, commandName, db);
    
    if (!redirectCheck.allowed && redirectCheck.redirect) {
      const message = AutoRedirect.getRedirectMessage(redirectCheck);
      return sock.sendMessage(chatId, { text: message }, { quoted: msg });
    }
  }

  if (db.users?.[sender]) {
    try {
      const PetManager = require('../rpg/utils/PetManager');
      const petData = PetManager.getPlayerData(sender);
      if (petData?.activePet && petData.pets?.length) {
        const now = Date.now();
        const minutesPassed = (now - (petData.lastHungerCheck || now)) / (1000 * 60);
        if (minutesPassed >= 1) {
          const activePet = petData.pets.find(p => p.instanceId === petData.activePet);
          if (activePet) {
            activePet.hunger = Math.min(100, (activePet.hunger || 0) + Math.floor(minutesPassed * 1));
            if (activePet.hunger > 70) {
              activePet.happiness = Math.max(0, (activePet.happiness || 100) - 1);
            }
            petData.lastHungerCheck = now;
            PetManager.save();
          }
        }
      }
    } catch (petErr) {}
  }

  if (chatId.endsWith('@g.us') && db.community) {
    const COMMAND_GROUP_MAP = {
      pvp:       'pvp',
      teampvp:   'pvp', // Push #96
      casino:    'casino',
      dungeon:   'dungeon',
      coop:      'dungeon',
      gate:      'dungeon',
      market:    'trading',
      trade:     'trading',
      send:      'trading',
      bank:      'trading',
      casino_r:  'trading',
    };

    const GROUP_DISPLAY = {
      pvp:     { emoji: '⚔️',  name: 'AlinRPG PvP',    desc: 'Challenge players, check ELO, and battle!' },
      casino:  { emoji: '🎰',  name: 'AlinRPG Casino',  desc: 'Slots, blackjack, roulette & more!' },
      dungeon: { emoji: '🏰',  name: 'AlinRPG Dungeon', desc: 'Gate runs, raids & co-op!' },
      trading: { emoji: '💰',  name: 'AlinRPG Market',  desc: 'Trade, market listings & bank!' },
    };

    const requiredType = COMMAND_GROUP_MAP[resolvedCommand] || COMMAND_GROUP_MAP[commandName];

    if (requiredType) {
      const groupLink = db.community[requiredType];
      const designatedGroupId = db.community[`${requiredType}_groupId`];

      if (groupLink && designatedGroupId && chatId !== designatedGroupId) {
        const info = GROUP_DISPLAY[requiredType];

        await sock.sendMessage(chatId, {
          text: `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n${info.emoji} *WRONG GROUP!*\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n@${sender.split('@')[0]}, */${commandName}* is only available in the *${info.name}* group!\n\n🔗 Join here → sent to your DM!\n━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
          mentions: [sender]
        }, { quoted: msg });

        try {
          await sock.sendMessage(sender, {
            text: `━━━━━━━━━━━━━━━━━━━━━━━━━━━\n${info.emoji} *${info.name}*\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\n${info.desc}\n\n🔗 *Join here:*\n${groupLink}\n━━━━━━━━━━━━━━━━━━━━━━━━━━━\nYou tried to use */${commandName}* in the wrong group.\nUse it there and it'll work! 🎮`
          });
        } catch(e) {
          await sock.sendMessage(chatId, {
            text: `🔗 ${info.name}: ${groupLink}`,
            mentions: [sender]
          });
        }

        return;
      }
    }
  }

  // Push #96h-z19: SUPPLICATION WORD — `/<word>` is the Shadow Monarch's own command (extract / call / name / release).
  if (!commands[resolvedCommand]) {
    try {
      const SA = require('../rpg/utils/ShadowArmy'); const _owner = SA.ownerOfWord(db, sender, commandName);
      if (_owner) { const _txt = SA.handle(_owner, args); try { saveDatabase(); } catch (e) {} await sock.sendMessage(chatId, { text: _txt }, { quoted: msg }); return; }
    } catch (e) {}
  }
  if (commands[resolvedCommand] && typeof commands[resolvedCommand].execute === 'function') {
    if (db.users?.[sender]) {
      db.users[sender].lastActive = Date.now();
    }

    if (chatId.endsWith('@g.us')) {
      const senderName = db.users?.[sender]?.name || sender.split('@')[0];
      CCTVManager.recordCommand(chatId, sender, senderName, resolvedCommand, db);
    }

    const { sendMulti } = require('../utils/multiMessage');
    const chunkedSock = new Proxy(sock, {
      get(target, prop) {
        if (prop === 'sendMessage') {
          return async (jid, content, opts) => {
            if (!content || typeof content !== 'object') {
              return target.sendMessage(jid, content, opts);
            }
            if (Array.isArray(content.sections)) {
              return sendMulti(target, jid, content, {
                quoted: opts?.quoted,
                ...content,
              });
            }
            const MEDIA_KEYS = ['image','video','audio','sticker','document','ptt'];
            const hasMedia = MEDIA_KEYS.some(k => content[k] !== undefined);
            if (!hasMedia && content.text && content.text.length > CHUNK_SIZE) {
              return sendChunked(target, jid, content.text, opts);
            }
            // Push #73: WhatsApp "rate-overlimit" is a throttle on OUR sends,
            // not a bug in the command. Back off and retry (1.5s, 3s, 6s)
            // instead of hammering again instantly and then aborting the
            // whole command with an error card.
            const isRate = (e) => /rate-overlimit|overlimit|429|too many/i.test(String(e && (e.message || e.data?.reason || e)));
            let lastErr = null;
            for (let attempt = 0; attempt < 4; attempt++) {
              try {
                const o = attempt === 0 ? opts : (() => { const c = { ...(opts || {}) }; delete c.quoted; return c; })();
                return await target.sendMessage(jid, content, o);
              } catch (err) {
                lastErr = err;
                if (!isRate(err)) {
                  if (attempt === 0) continue; // one retry without `quoted` for non-rate errors
                  throw err;
                }
                await new Promise(r => setTimeout(r, 1500 * Math.pow(2, attempt)));
              }
            }
            console.error('[send] gave up after rate-overlimit backoff:', lastErr && lastErr.message);
            return null;
          };
        }
        return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop];
      }
    });
    try {
      // Batch-39: owner auto-Pro scrapped — strip any leftover lifetime stamp.
      try { if (Perms.stripAutoPro(db, sender)) saveDatabase(); } catch(e) {}
      if (db.users?.[sender]) {
        try { if (require('../rpg/utils/GearSystem').regenUnequippedDurability(db.users[sender]) > 0) saveDatabase(); } catch (e) {} // Push #87/#88: silent rest-mending (slot #1 only)
        try {
          const { ensureTodayQuests } = require('../rpg/utils/QuestDispatcher');
          ensureTodayQuests(db.users[sender]);
          saveDatabase();
        } catch(e) {}
      }

      await commands[resolvedCommand].execute(
        chunkedSock,
        msg,
        args,
        getDatabase,
        saveDatabase,
        sender
      );

      const _db = getDatabase();
      if (_db.users?.[sender]) {
        const player = _db.users[sender];
        awardCommandXP(player, saveDatabase, chunkedSock, chatId);

        try {
          const { checkSnapshotAchievements } = require('../rpg/utils/ActivityTracker');
          // NOTE: daily-quest progress is tracked at the point of ACTUAL completion
          // inside each command (kill on kill, pvp on win, craft on craft, ...).
          // The old generic per-command map counted mere command INVOCATIONS
          // (e.g. /pvp status counted as a duel win, /attacks shop as pattern
          // use) and double-counted alongside in-command dispatches — removed.
          await checkSnapshotAchievements(player, chunkedSock, sender, chatId);
          saveDatabase();
        } catch(e) {}
      }

    } catch (error) {
      console.error(`❌ Error executing ${resolvedCommand}:`, error);
      // Push #73: a WhatsApp send throttle must never be reported to the
      // community as a command failure — the game state already advanced.
      if (/rate-overlimit|overlimit|send timed out|timed out|Timed Out|Connection Closed|Connection Terminated|not-authorized|rate limit|too many|socket hang up|ECONNRESET|ETIMEDOUT/i.test(String(error && error.message))) return; // Push #96h-z11: transport/spam/rate errors are SILENT

      // Hardened: if the error card itself can't send (e.g. WhatsApp
      // rate-overlimit), swallow it instead of rejecting unhandled (which
      // surfaces to the user as total command silence).
      try {
        await sock.sendMessage(
          chatId,
          {
            text:
              '❌ An error occurred while executing the command.\n\n' +
              `Command: ${resolvedCommand}\n` +
              `Error: ${error.message}`,
          },
          { quoted: msg }
        );
      } catch (sendErr) {
        console.error(`❌ Error-card send failed for ${resolvedCommand}:`, sendErr.message);
      }
    }
  } else {
    const allCmds = Object.keys(commands);
    let bestMatch = null;
    let bestScore = 0;
    if (commandName && commandName.length > 1) {
      for (const cmd of allCmds) {
        let score = 0;
        const a = commandName.toLowerCase();
        const b = cmd.toLowerCase();
        for (let i = 0; i < Math.min(a.length, b.length); i++) {
          if (a[i] === b[i]) score += 2; else break;
        }
        for (const ch of a) if (b.includes(ch)) score++;
        score -= Math.abs(a.length - b.length);
        if (score > bestScore) { bestScore = score; bestMatch = cmd; }
      }
    }
    const suggestion = bestMatch && bestScore > 2
      ? `\n\n🤔 Did you mean *${config.prefix}${bestMatch}*?`
      : `\n\nUse *${config.prefix}help* to see all commands.`;
    await sock.sendMessage(
      chatId,
      {
        text: `❌ No such command: *${config.prefix}${commandName}*${suggestion}`,
      },
      { quoted: msg }
    );
  }
};
