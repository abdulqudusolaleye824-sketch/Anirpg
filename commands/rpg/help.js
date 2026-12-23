// ═══════════════════════════════════════════════════════════════
// HELP COMMAND - Compact command list & detailed command guides
// ═══════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const UI = require('../../rpg/utils/UI');

const KNOWN_SUBCOMMANDS = {
  reset: ['@user', 'restore', 'cooldown'],
  jobskill: ['1', '2', '3', '<name>'],
  supplication: ['<word>'],
  sackstatus: ['<serial>'],
  bug: ['<describe the bug>', 'list', 'delete <id>'],
  antilink: ['on', 'off'],
  antimention: ['on', 'off'],
  spawnstatus: ['dm', 'gc'],
  bank: ['create', 'register', 'deposit', 'withdraw', 'info', 'accounts', 'list', 'collect'],
  guild: ['create', 'join', 'leave', 'list', 'info', 'members', 'promote', 'upgrade', 'shop', 'deposit', 'withdraw', 'hire', 'accept', 'decline', 'disband', 'war', 'vault', 'icon', 'bio', 'rename', 'keys'],
  store: ['E', 'D', 'C', 'B', 'A', 'S', 'info', 'buy'],
  armory: ['E', 'D', 'C', 'B', 'A', 'S', 'info', 'buy'],
  joingc: ['--silent'],
  gclist: ['[bot name] (e.g. rem)', 'gchidden [bot name]'],
  gatetimer: ['--2 (hours)', '--default'],
  spawngate: ['--rank S', '--S'],
  guildwar: ['history', 'board'],
  gw: ['history', 'board'],
  myguild: ['view', 'rankings'],
  use: ['heal', 'energy', 'revive', 'gvc', 'gold', 'silver', 'bronze'],
  gate: ['info', 'buy', 'status'],
  gates: ['info', 'buy', 'status'],
  affiliate: ['hire', 'grant', 'accept', 'reject', 'list'],
  aff: ['hire', 'grant', 'accept', 'reject', 'list'],
  gateraid: ['attack', 'skill', 'status', 'boss'],
  raid: ['attack', 'skill', 'status', 'boss'],
  gr: ['attack', 'skill', 'status', 'boss'],
  setgroup: ['show', 'link', 'reset', 'support', 'pvp', 'dungeon', 'casino', 'guild', 'mods'],
  setgc: ['show', 'link', 'reset', 'support', 'pvp', 'dungeon', 'casino', 'guild', 'mods'],
  casino: ['slots', 'blackjack', 'roulette', 'dice', 'coinflip'],
  market: ['list', 'buy', 'cancel', 'search', 'mylistings'],
  trade: ['offer', 'accept', 'decline', 'cancel', 'status'],
  shop: ['potions', 'gear', 'weapons', 'armor', 'buy'],
  craft: ['<item> --<KEY> (preview card)', '<item> --<KEY> confirm (light the forge · 90% · timed: E 12h → S 5d, Pro half)', 'status (forges in progress)', 'Shaman: confirm quality (+20%) | confirm quantity (−20% time)'],
  forge: ['<item> --<KEY>', '<item> --<KEY> confirm'],
  mine: ['(swing on a cleared floor, 3×/floor)', 'info', 'shop', 'buy <#>'],
  labyrinth: ['buy (guild master, 1/week)', 'open (dungeon GC)', 'join', 'attack [#]', 'skill <name>', 'heal', 'leave', 'end (leader)'],
  cooldowns: ['list', 'set <cmd> <5-50> (owner)'],
  pet: ['info', 'feed', 'train', 'play', 'level', 'equip', 'unequip', 'list'],
  caught: ['info', 'feed', 'train', 'play', 'level', 'equip', 'unequip', 'list'],
  catchpet: ['info', 'feed', 'train', 'play', 'level', 'equip', 'unequip', 'list'],
  inventory: ['weapons', 'armor', 'potions', 'artifacts', 'accessories', 'materials', 'keystones'],
  inv: ['weapons', 'armor', 'potions', 'artifacts', 'accessories', 'materials', 'keystones'],
  set: ['antilink', 'slowmode', 'allowed', 'spawn'],
  gcset: ['antilink', 'slowmode', 'allowed', 'spawn'],
  botpersonality: ['start', 'switch', 'hi', 'setainame', 'bots', 'stopbot'],
  bots: ['start', 'switch', 'hi', 'setainame', 'bots', 'stopbot'],
  aimode: ['<bot>', 'all', 'on', 'off', 'status'],
  botai: ['<bot>', 'all', 'on', 'off', 'status'],
  switch: ['personality_name'],
  daily: ['claim', 'info', 'list'],
  quest: ['info', 'claim', 'list'],
  pvp: ['challenge', 'accept', 'decline', 'stats', 'leaderboard'],
  teampvp: ['create', 'join a|b', 'start', 'handicap on|off', 'switch <n>', 'status', 'leave', 'cancel', 'forfeit', 'record'],
  cctv: ['status', 'report', 'list'],
  allowgc: ['pvp', 'dungeon', 'support', 'casino', 'guild', 'mods'],
  ssub: ['list', 'add', 'remove'],
  awaken: ['check', 'ascend', 'prestige'],
  ascend: ['check', 'ascend', 'prestige'],
  prestige: ['check', 'ascend', 'prestige'],
  attacks: ['list', 'set', 'info', 'again'],
  attack: ['list', 'set', 'info', 'again'],
  ap: ['list', 'set', 'info'],
  class: ['change', 'info', 'list'],
  myclass: ['change', 'info', 'list'],
  cls: ['change', 'info', 'list'],
  aura: ['info', 'equip', 'unequip'],
  auras: ['info', 'equip', 'unequip'],
  constellation: ['info', 'activate'],
  dungeon: ['enter', 'info', 'status'],
  artifact: ['list', 'equip', 'unequip', 'info'],
  killspawn: ['clear'],
  quote: ['text_or_reply'],
  q: ['text_or_reply'],
  steal: ['pack | author', 'reply_sticker'],
  s: ['pack | author', 'reply_sticker'],
  sticker: ['pack | author', 'reply_image'],
  party: ['create', 'status', 'ready', 'raid', 'join', 'advance', 'boss', 'proceed', 'heal', 'revive', 'leave', 'kick'],
  friend: ['add', 'remove', 'list'],
  setserf: ['@bot'],
  approveserf: ['accept', 'decline'],
  restart: ['[bot_name]'],
  profile: ['view', 'bio'],
  p: ['view', 'bio'],
  me: ['view', 'bio'],
  stats: ['view', 'allocate'],
  quiz: ['stop'],
  emoji: ['stop'],
  guess: [],
  hangman: ['stop'],
  hang: [],
  typerace: ['stop'],
  ttt: ['accept', 'decline', 'forfeit'],
  chess: ['accept', 'decline', 'forfeit'],
  ch: ['accept', 'decline', 'forfeit'],
};

let commandMapCache = null;

function getAllCommands() {
  if (commandMapCache) return commandMapCache;
  const map = new Map();
  const dirs = [
    path.join(__dirname, '..', '..', 'commands'),
    path.join(__dirname, '..', '..', 'commands', 'rpg')
  ];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir);
    for (const file of files) {
      if (!file.endsWith('.js')) continue;
      try {
        const mod = require(path.join(dir, file));
        if (!mod || typeof mod !== 'object') continue;
        if (mod.name && typeof mod.execute === 'function') {
          map.set(mod.name.toLowerCase(), mod);
          if (Array.isArray(mod.aliases)) {
            mod.aliases.forEach(a => map.set(a.toLowerCase(), mod));
          }
        } else {
          for (const sub of Object.values(mod)) {
            if (sub && sub.name && typeof sub.execute === 'function') {
              map.set(sub.name.toLowerCase(), sub);
              if (Array.isArray(sub.aliases)) {
                sub.aliases.forEach(a => map.set(a.toLowerCase(), sub));
              }
            }
          }
        }
      } catch (e) {}
    }
  }
  commandMapCache = map;
  return map;
}

module.exports = {
  name: 'help',
  aliases: ['h', 'menu', 'commands'],
  description: 'Display help and command list',
  usage: '/help [command]',
  category: 'system',

  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;

    // 🔹 /help <command> or /h <command>
    if (args[0]) {
      const cmdName = args[0].toLowerCase();
      const allCommands = getAllCommands();
      const command = allCommands.get(cmdName);

      const _ownerOnly = command && /\[owner\]|owner[: -]only|\bowner:|^👑 owner/i.test(String(command.description || '')) && !require('../../utils/permissions').isBotOwner(getDatabase(), sender);
      if (!command || _ownerOnly) {
        return sock.sendMessage(
          chatId,
          { text: `❌ Unknown command: *${cmdName}*\nUse /help to see all commands.` },
          { quoted: msg }
        );
      }

      const aliases = Array.isArray(command.aliases) && command.aliases.length
        ? command.aliases.map(a => '/' + a).join(', ')
        : 'none';

      const rawSub = command.subcommands || command.subCommands || KNOWN_SUBCOMMANDS[cmdName] || KNOWN_SUBCOMMANDS[command.name];
      const subcommands = Array.isArray(rawSub) && rawSub.length
        ? rawSub.join(', ')
        : null;

      const viewer = getDatabase()?.users?.[sender];
      let sameCat = [];
      try {
        const seen = new Set();
        for (const mod of getAllCommands().values()) {
          if ((mod.category || 'general') === (command.category || 'general') && mod.name !== command.name && !seen.has(mod.name)) {
            seen.add(mod.name);
            sameCat.push('/' + mod.name);
          }
          if (sameCat.length >= 6) break;
        }
      } catch (e) {}
      const detailMessage = UI.card(viewer, {
        icon: '📘', title: 'COMMAND DETAILS',
        lines: [
          `🔹 *Name:* /${command.name}`,
          `📝 *Description:* ${command.description || 'No description available'}`,
          `📌 *Usage:* ${command.usage || `/${command.name}`}`,
          `🔁 *Aliases:* ${aliases}`,
          `📂 *Category:* ${command.category || 'general'}`,
          ...(subcommands ? [`⚡ *Subcommands:* ${subcommands}`] : []),
          // Push #97: every command's per-player cooldown is shown here.
          ...(() => { try { const CC = require('../../rpg/utils/CommandCooldown'); const _s = CC.secondsFor(command.name, getDatabase()); return [`⏱️ *Cooldown:* ${_s}s per player (Pro ${Math.max(CC.MIN_S, Math.round(_s * 0.75))}s · owners exempt)`]; } catch (e) { return []; } })(),
        ],
        proLines: sameCat.length ? [`🔗 *More ${command.category || 'general'}:*`, `  ${sameCat.join(' · ')}`] : [],
        tip: `/${command.name} to run it`,
      });

      return sock.sendMessage(chatId, { text: detailMessage }, { quoted: msg });
    }

    // 🔹 Main Help Page (Categorized list of all main commands)
    const viewerH = getDatabase()?.users?.[sender];
    // Push #96h-z18: COMPACT MENU — command names only (details live in /help <cmd>); Owner-only commands are hidden.
    const menuLines = [
      `👤 *PLAYER:* /register /profile /stats /rank /inventory /balance /daily /quest /box /weekly /challenges /cooldowns /strikes /achievements /title /settings /timezone /xp`,
      ``,
      `⚔️ *COMBAT:* /party /gateraid /gate /dungeon /instance /labyrinth /mine /boss /skill /classcmd /attacks /flee /guard /revive /pvp /teampvp /creator`,
      ``,
      `🏝️ *JEJU RAID:* /event /ejoin /einfo /estats /epoints /elb /eshop /eventafk /attack`,
      ``,
      `🔧 *GEAR & PROGRESSION:* /store /equip /unequip /gear /weapon /swap /mend /find /use /buff /craft /recycle /scroll /mine /enchant /upgrade /giveup /class /skills /rune /job /jobskill /supplication /domain /awaken /reawakening /artifact /aura /constellation /skin`,
      ``,
      `🐾 *PETS:* /pet /catch /petswap /eggs /food`,
      ``,
      `🏰 *GUILD & ECONOMY:* /guild /sackstatus /guildwar /myguild /gtag /guildwages /contract /wages /affiliate /market /trade /shop /bank /send /gift <PC> @hunter /history /casino /cashout /rob /code`,
      ``,
      `💎 *PRO:* /prostore /prosub /profaq /procoin /box /battlepass /pass /lockprofile /unlockprofile /setcustom /getpp`,
      ``,
      `🎮 *MINI-GAMES:* /games /quiz /a /ttt /chess /move /forfeit /emoji /guess /hangman /hang /typerace`,
      ``,
      `🌍 *SOCIAL & MEDIA:* /steal /sticker /quote /retrieve /seticon /setbio /afk /friend /leaderboard /ranking /top /mods /community /support /gclink /gcmart /rules /subscribe /suggest /bug`,
      `  /imagine /ai /lyrics /play /ytmp3 /ytmp4 /tt /facebook /insta /pinterest /pindl`,
      ``,
      `🛡️ *GROUP ADMIN:* /kick /promote /demote /pm /mute /unmute /ban /unban /tagall /antilink /antimention /slowmode /chatbot /welcome /goodbye /close /open /delete /disable /enable /groupcmd /announce /setgroup /sub /spawnstatus /killspawn /closegate /reset /restart /start /switch /aimode /setserf /approveserf /bots`,
    ];
    // Push #102f: MODERATION line — bot mods only (separate from group admins), shown only to mods/owners.
    try { const _P = require('../../utils/permissions'); if (_P.isBotMod(getDatabase(), sender) || _P.isBotOwner(getDatabase(), sender)) menuLines.push('', '⭐ *MODERATION (bot mods):* /announce /cb @hunter (battle-state clear + combat cooldown reset) /upgrade-r <slot#> @hunter (skill reset; 1M fee ×1.5) /reset <@> /restart /spawnstatus /killspawn /closegate /burnkey /approveserf /setgroup /setpp /groupcmd /botstats /botid /cctv /maintenance /transactions <@> /gclist [bot] /gchidden [bot] /joingc /leavegc /welcome /goodbye /antilink /antimention /aimode /prousers /mods /ytstatus /birthday'); } catch (e) {}
    // z25: owner-only block appended at runtime (never in the public menu source).
    try { if (require('../../utils/permissions').isBotOwner(getDatabase(), sender)) menuLines.push(['👑 *OWNER:* /spawngate --rank S (in GC) · /gatetimer --2|--default (global) · /serverip (DM) · /ownerblockcheck · /gcsweep · /ucmd <cmd> (last 50 uses: who · GC · text) · /ba <@|reply> (bank access, ₦40,000) · /ba remove · /ba list · /bug list · /bug reply <id> [text] · /resetstrikes · /strikes @u · /domain pending · /domain approve|reject <id> · /broadcast <msg|resume|status> · /bugs · /suggestions · /suggestion list|approve|reject|ban|reply <id> · /domain ban <id> · /bug delete <id> · /closeall /openall · /dbdump · /bots · /kill <bot> · /reset <bot> · /cooldowns set <cmd> <s> · /set --mod --false <serial> · /ver' + 'sion', '\n👑 *OWNER+:* /add' + 'xp · /addnexus · /addup <@|reply> <n> (Upgrade Points) · /addmana <@|reply> <n> (💎 Mana Stones) · /addpc <@|reply> <n> (PC) · /add{up|mana|nexus|pc} --all <n> (every hunter, silent, DM only) · /spawn <item|material|rarity> · /spawn essence <E–SS> [qty] · /exile <number> [reason] (DM) · /exile list · /exile lift <number> · /bleep <E–S|SS> @hunter (SS = owner-only rank: +50% over S, PINNACLE OF EVOLUTION title, +30% aura farm) · /upgrade-r <slot#> @hunter (MOD too — reset a skill to Lv.1, refund Nexus/credits; fee 1M Nexus ×1.5 per reset, paid by the hunter)'].join('')); } catch (e) {}
    const message = UI.card(viewerH, {
      icon: '📋', title: '✦ 𝐀𝐬𝐭𝐫𝐚™ COMMAND MENU',
      lines: menuLines,
      proLines: [`${viewerH?.name ? `👋 Hey *${viewerH.name}*! ` : ''}🌟 PRO active — every card is deluxe.`],
      tip: '*/help <command>* for usage, aliases & subcommands',
    });

    try {
      const bannerPath = path.join(__dirname, '..', '..', 'assets', 'help_banner.jpg');
      if (fs.existsSync(bannerPath)) {
        await sock.sendMessage(chatId, { image: fs.readFileSync(bannerPath), caption: message }, { quoted: msg });
      } else {
        await sock.sendMessage(chatId, { text: message }, { quoted: msg });
      }
    } catch (e) {
      await sock.sendMessage(chatId, { text: message }, { quoted: msg });
    }
  }
};
