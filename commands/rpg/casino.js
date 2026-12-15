const { updatePlayerNexus } = require('../../rpg/utils/NexusManager');
const { logTransaction } = require('../../rpg/utils/TransactionLog');
const DC = require('../../rpg/utils/DailyChallenges');
const Buttons = (()=>{ try { return require('../../utils/buttons'); } catch(e){ return null; } })();

// Anti-spam: Per-game cooldowns (ms)
const lastPlayTime = new Map(); // key: `${sender}:${game}`
const GAME_COOLDOWNS = {
  slots:     30_000,  // 30 seconds
  slot:      30_000,
  blackjack: 15_000,  // 15 seconds
  bj:        15_000,
  roulette:  20_000,  // 20 seconds
  roul:      20_000,
  dice:      10_000,  // 10 seconds
  aviator:   30_000,  // 30 seconds
  avi:       30_000,
};

// ✅ NEW: Store active casino sessions per group chat
const activeCasinoSessions = new Map();
const casinoTimers = new Map(); // chatId -> auto-close timeout (re-armed after restarts)

// Shared casino closer: clears state + timer, re-locks a locked group,
// announces the close. Used by the auto-close timer AND /casino close.
async function finishCasinoSession(sock, chatId, getDatabase, saveDatabase, opts = {}) {
  const db = getDatabase();
  const sess = activeCasinoSessions.get(chatId);
  activeCasinoSessions.delete(chatId);
  try { if (db && db.casinoSessions) delete db.casinoSessions[chatId]; } catch (e) {}
  try { if (casinoTimers.has(chatId)) { clearTimeout(casinoTimers.get(chatId)); casinoTimers.delete(chatId); } } catch (e) {}
  try { saveDatabase(); } catch (e) {}
  const frame = opts.frame || (sess && sess.frame) || '━━━━━━━━━━━━━━━━━━━━━━━';
  let lockNote = '';
  if (sess && sess.wasLocked) {
    try { await sock.groupSettingUpdate(chatId, 'announcement'); lockNote = '\n🔒 Group re-locked.'; }
    catch (e) { lockNote = '\n⚠️ Could not re-lock group (bot needs admin).'; }
  }
  const headline = opts.headline || `⏰ Time's up! The casino has closed.`;
  return sock.sendMessage(chatId, {
    text: `${frame}\n🎰 CASINO CLOSED 🎰\n${frame}\n${headline}\n\nThanks for playing! 🎲${lockNote}\n${frame}`
  }, opts.quoted ? { quoted: opts.quoted } : {});
}

// Arm (or re-arm) the auto-close timer. Safe to call repeatedly — any
// previous timer for the chat is cleared first, so timers never stack.
function armAutoClose(sock, chatId, getDatabase, saveDatabase) {
  try { if (casinoTimers.has(chatId)) clearTimeout(casinoTimers.get(chatId)); } catch (e) {}
  const db = getDatabase();
  const sess = activeCasinoSessions.get(chatId) || (db && db.casinoSessions && db.casinoSessions[chatId]);
  if (!sess || !sess.endTime) return;
  const delay = Math.max(1000, sess.endTime - Date.now());
  casinoTimers.set(chatId, setTimeout(() => {
    if (!activeCasinoSessions.has(chatId)) return;
    finishCasinoSession(sock, chatId, getDatabase, saveDatabase).catch(() => {});
  }, delay));
}

module.exports = {
  name: 'casino',
  description: 'Try your luck at the casino!',
  
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    const chatId = msg.key.remoteJid;
    const db = getDatabase();
    const player = db.users[sender];

    if (!player) {
      return sock.sendMessage(chatId, {
        text: '❌ You are not registered!'
      }, { quoted: msg });
    }
    const UI = require('../../rpg/utils/UI');
    const pro = UI.isPro(player);
    const FRAME = pro ? UI.PRO_BAR : UI.FREE_BAR;

    // Sessions persist in db (a restart wipes the in-memory Map). Restore here
    // and lazily expire — an open casino survives deploys, an expired one
    // reads as closed even if its auto-close timer died with the process.
    if (!db.casinoSessions) db.casinoSessions = {};
    for (const [cid, sess] of Object.entries(db.casinoSessions)) {
      if (!sess || sess.endTime <= Date.now()) {
        // Expired while the process was down: best-effort silent re-lock so
        // the group isn't left open forever, then drop the dead session.
        if (sess && sess.wasLocked && String(cid).endsWith('@g.us')) {
          try { await sock.groupSettingUpdate(cid, 'announcement'); } catch (e) {}
        }
        delete db.casinoSessions[cid];
      } else if (!activeCasinoSessions.has(cid)) {
        activeCasinoSessions.set(cid, sess);
        armAutoClose(sock, cid, getDatabase, saveDatabase);
      }
    }

    const game = args[0]?.toLowerCase();
    const betAmount = parseInt(args[1]);
    let _auraHit = 0; // casino-loss aura hit (10-20), set in each loss branch

    // ============================================
    // ADMIN COMMAND: /casino open [minutes]
    // ============================================
    if (game === 'open') {
      const Mod = require('../../rpg/utils/ModerationUtils');
      if (!Mod.canModerate(db, sender)) {
        return sock.sendMessage(chatId, { 
          text: '❌ Only admins can open casino sessions!' 
        }, { quoted: msg });
      }

      // Check if already open
      if (activeCasinoSessions.has(chatId)) {
        const session = activeCasinoSessions.get(chatId);
        const remaining = Math.ceil((session.endTime - Date.now()) / 1000 / 60);
        return sock.sendMessage(chatId, { 
          text: `⚠️ Casino is already open!\n\n⏱️ Time remaining: ${remaining} minutes` 
        }, { quoted: msg });
      }

      // Duration: first numeric token after `open` — `/casino open 60`,
      // `/casino open | 60`, `60m`, `2h` all work (default 10 minutes).
      let minutes = 10;
      for (const tok of args.slice(1)) {
        const dm = String(tok).match(/^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)?$/i);
        if (dm) {
          const n = parseInt(dm[1], 10);
          minutes = dm[2] && /^h/i.test(dm[2]) ? n * 60 : n;
          break;
        }
      }
      
      if (minutes < 1 || minutes > 1440) { // Max 24 hours
        return sock.sendMessage(chatId, { 
          text: '❌ Duration must be between 1-1440 minutes (1 min - 24 hours)!' 
        }, { quoted: msg });
      }

      const endTime = Date.now() + (minutes * 60 * 1000);

      // Unmute the group for betting (re-locked on close/expiry if it was locked).
      // The unmute is ALWAYS attempted — the lock flag only decides the re-lock.
      let wasLocked = false, muteNote = '';
      if (chatId.endsWith('@g.us')) {
        try {
          const meta = await sock.groupMetadata(chatId);
          const ann = meta ? meta.announce : undefined;
          wasLocked = ann === true || ann === 'true' || ann === 1 || ann === '1';
          await sock.groupSettingUpdate(chatId, 'not_announcement');
          muteNote = wasLocked
            ? '\n🔓 Group unmuted for betting — re-locks when the casino closes.'
            : '\n🔓 Group is open for betting.';
        } catch (e) { muteNote = '\n⚠️ Could not unmute group (bot needs admin).'; }
      }

      activeCasinoSessions.set(chatId, {
        startTime: Date.now(),
        endTime: endTime,
        duration: minutes,
        openedBy: player.name,
        wasLocked,
        frame: FRAME
      });
      db.casinoSessions[chatId] = activeCasinoSessions.get(chatId);
      try { saveDatabase(); } catch (e) {}

      // Auto-close when time expires (re-locks the group if it was locked).
      armAutoClose(sock, chatId, getDatabase, saveDatabase);

      return sock.sendMessage(chatId, { 
        text: `${FRAME}
🎰 CASINO NOW OPEN! 🎰
${FRAME}
Opened by: ${player.name}
⏱️ Duration: ${minutes} minutes

${FRAME}
🎮 AVAILABLE GAMES:
${FRAME}
🎰 /casino slots [bet]
🃏 /casino blackjack [bet]
🎡 /casino roulette [bet] [choice]
🎲 /casino dice [bet] [over/under] [#]
✈️ /casino aviator [bet]

${FRAME}
💠 Min bet: 50 Nexus
💠 Max bet: 5,000 Nexus (10,000 for PRO)
⏱️ Cooldown: 3 seconds

🎉 Good luck everyone! 🎉${muteNote}
${FRAME}`
      }, { quoted: msg });
    }

    // ============================================
    // ADMIN COMMAND: /casino close
    // ============================================
    if (game === 'close') {
      const Mod = require('../../rpg/utils/ModerationUtils');
      if (!Mod.canModerate(db, sender)) {
        return sock.sendMessage(chatId, { 
          text: '❌ Only admins can close casino sessions!' 
        }, { quoted: msg });
      }

      if (!activeCasinoSessions.has(chatId)) {
        return sock.sendMessage(chatId, { 
          text: '❌ Casino is not open in this chat!' 
        }, { quoted: msg });
      }

      return finishCasinoSession(sock, chatId, getDatabase, saveDatabase, {
        headline: `Closed by: ${player.name}`, frame: FRAME, quoted: msg,
      });
    }

    // ============================================
    // ADMIN COMMAND: /casino status
    // ============================================
    if (game === 'status') {
      if (!activeCasinoSessions.has(chatId)) {
        return sock.sendMessage(chatId, { 
          text: `${FRAME}
🎰 CASINO STATUS 🎰
${FRAME}
Status: 🔴 CLOSED

Admins can open with:
/casino open [minutes]
${FRAME}` 
        }, { quoted: msg });
      }

      const session = activeCasinoSessions.get(chatId);
      const elapsed = Math.floor((Date.now() - session.startTime) / 1000 / 60);
      const remaining = Math.ceil((session.endTime - Date.now()) / 1000 / 60);

      return sock.sendMessage(chatId, { 
        text: `${FRAME}
🎰 CASINO STATUS 🎰
${FRAME}
Status: 🟢 OPEN

Opened by: ${session.openedBy}
Duration: ${session.duration} minutes
Elapsed: ${elapsed} minutes
⏱️ Remaining: ${remaining} minutes

${FRAME}
Place your bets! 🎲
${FRAME}` 
      }, { quoted: msg });
    }

    // ============================================
    // CHECK IF CASINO IS OPEN (For all games)
    // ============================================
    if (game && ['slots', 'slot', 'blackjack', 'bj', 'roulette', 'roul', 'dice', 'aviator', 'avi'].includes(game)) {
      // Check if in group chat
      const isGroup = chatId.endsWith('@g.us');
      
      if (isGroup && !activeCasinoSessions.has(chatId)) {
        return sock.sendMessage(chatId, { 
          text: `${FRAME}
🔒 CASINO CLOSED 🔒
${FRAME}
The casino is not open in this group.

Admins can open with:
/casino open [minutes]

Example: /casino open 30
${FRAME}` 
        }, { quoted: msg });
      }
    }

    // Initialize casino stats
    if (!player.casino) {
      player.casino = {
        totalWon: 0,
        totalLost: 0,
        gamesPlayed: 0,
        biggestWin: 0,
        jackpotsHit: 0
      };
    }

    // ============================================
    // MAIN CASINO MENU (No cooldown for viewing menu)
    // ============================================
    if (!game) {
      if (!player.casino) player.casino = { gamesPlayed: 0, totalWon: 0, totalLost: 0, biggestWin: 0, jackpotsHit: 0 };
      const net = (player.casino.totalWon || 0) - (player.casino.totalLost || 0);
      const text = UI.card(player, {
        icon: '🎰', title: 'ROYAL CASINO',
        lines: [
          `💠 Your Nexus: *${UI.num(player.gold)}*`,
          ``,
          `🎮 *GAMES AVAILABLE*`,
          `1️⃣ 🎰 SLOTS — /casino slots [bet] · 2x-500x`,
          `2️⃣ 🃏 BLACKJACK — /casino blackjack [bet] · 2x/2.5x`,
          `3️⃣ 🎡 ROULETTE — /casino roulette [bet] [choice] · 2x-36x`,
          `4️⃣ 🎲 DICE — /casino dice [bet] [over/under] [#]`,
          `5️⃣ ✈️ AVIATOR — /casino aviator [bet] · up to 50x!`,
          ``,
          `📊 *YOUR CASINO STATS*`,
          `🎮 Games: *${UI.num(player.casino.gamesPlayed)}* · 🏆 Biggest: *${UI.num(player.casino.biggestWin)}* · 💎 Jackpots: *${UI.num(player.casino.jackpotsHit)}*`,
          `⚠️ Min 50 · Max 30,000 · Cooldowns: S30s/BJ15s/R20s/D10s`,
        ],
        proLines: [`💎 *PRO HIGH ROLLER*`, `  📈 Net: *${net >= 0 ? '+' : ''}${UI.num(net)}* · Won ${UI.num(player.casino.totalWon)} / Lost ${UI.num(player.casino.totalLost)}`],
        tip: 'Aviator pays up to 100x — cash out before the crash',
      });
      return sock.sendMessage(chatId, { text }, { quoted: msg });
    }

    // ============================================
    // ANTI-SPAM CHECK (Per-game cooldowns)
    // ============================================
    const now = Date.now();
    const isPro = !!((player.isPro || player.proStatus) && player.proExpiresAt && player.proExpiresAt > now);
    let cooldownMs = GAME_COOLDOWNS[game] || 10_000;
    if (isPro) cooldownMs = Math.floor(cooldownMs * 0.5);

    const cooldownKey = `${sender}:${game}`;
    const lastPlay = lastPlayTime.get(cooldownKey) || 0;
    const timeSinceLastPlay = now - lastPlay;

    if (timeSinceLastPlay < cooldownMs) {
      const remaining = Math.ceil((cooldownMs - timeSinceLastPlay) / 1000);
      return sock.sendMessage(chatId, { 
        text: `⏱️ *${game.toUpperCase()}* cooldown!\nWait *${remaining}s* before playing again.${isPro ? ' (🌟 PRO 50% Reduced Cooldown)' : ''}` 
      }, { quoted: msg });
    }

    // Validate bet
    if (!betAmount || isNaN(betAmount) || betAmount < 50) {
      return sock.sendMessage(chatId, { 
        text: '❌ Minimum bet is 50 Nexus!' 
      }, { quoted: msg });
    }

    // Max bet: 5,000 Nexus (10,000 for Pro). Casino payouts are NEVER
    // Pro-doubled — the higher cap is the Pro casino perk.
    const maxBet = pro ? 10000 : 5000;
    if (betAmount > maxBet) {
      return sock.sendMessage(chatId, {
        text: `❌ Maximum bet is ${maxBet.toLocaleString()} Nexus${pro ? '' : ' (10,000 for PRO)'}!`
      }, { quoted: msg });
    }

    if ((player.gold || 0) < betAmount) {
      return sock.sendMessage(chatId, { 
        text: `❌ Not enough Nexus!\n\nYou have: ${player.gold || 0}\nNeed: ${betAmount}` 
      }, { quoted: msg });
    }

    // An UNDER 1 prediction cannot win on a 1–100 die. Reject it before
    // arming the cooldown or touching the balance.
    if (game === 'dice' && String(args[2] || '').toLowerCase() === 'under' && parseInt(args[3], 10) === 1) {
      return sock.sendMessage(chatId, { text: '❌ UNDER 1 cannot win on a 1–100 die. Choose UNDER 2–99 or OVER 1–99.' }, { quoted: msg });
    }

    // ============================================
    // UPDATE LAST PLAY TIME (After validation)
    // ============================================
    lastPlayTime.set(cooldownKey, now);

    // ============================================
    // GAME 5: AVIATOR ✈️ (crash multiplier)
    // ============================================
    if (game === 'aviator' || game === 'avi') {
      const Aviator = require('../../rpg/utils/Aviator');
      if (Aviator.getFlight(sender)) {
        return sock.sendMessage(chatId, {
          text: `✈️ You're already flying! Cash out with */cashout* or wait for the crash.`
        }, { quoted: msg });
      }
      const launched = await Aviator.startFlight({ sock, chatId, sender, bet: betAmount, player, saveDatabase, quoted: msg });
      if (!launched.ok) {
        return sock.sendMessage(chatId, {
          text: launched.error === 'already'
            ? `✈️ You're already flying! Cash out with */cashout* or wait for the crash.`
            : `❌ Could not launch your flight — your bet was refunded. Try again!`
        }, { quoted: msg });
      }
      // Cash-out prompt — one-tap button first, plain text underneath
      // (/cashout always works no matter what renders).
      try {
        if (Buttons?.sendButtons) {
          await Buttons.sendButtons(sock, chatId, {
            text: `💰 *${player.name}* is flying — tap below or type */cashout* to cash out!`,
            buttons: Buttons.quickReplies([[`💰 Cash Out`, `/cashout`]]),
          }, msg);
        } else {
          throw new Error('no-buttons');
        }
      } catch (e) {
        try {
          await sock.sendMessage(chatId, {
            text: `💰 *${player.name}* is flying — type */cashout* to cash out!`
          }, { quoted: msg });
        } catch (e2) { /* prompt is a convenience — /cashout always works */ }
      }
      return;
    }

    // ============================================
    // GAME 1: SLOT MACHINE 🎰
    // ============================================
    if (game === 'slots' || game === 'slot') {
      const symbols = ['🍒', '🍋', '🍊', '🍇', '🔔', '💎', '7️⃣', '⭐'];
      const weights = [30, 25, 20, 15, 8, 1.5, 0.4, 0.1]; // % chance
      
      // Weighted random selection
      function spinReel() {
        const rand = Math.random() * 100;
        let cumulative = 0;
        for (let i = 0; i < symbols.length; i++) {
          cumulative += weights[i];
          if (rand < cumulative) return symbols[i];
        }
        return symbols[0];
      }

      const reel1 = spinReel();
      const reel2 = spinReel();
      const reel3 = spinReel();

      let winAmount = 0;
      let message = '';
      let isJackpot = false;

      // Check for wins
      if (reel1 === reel2 && reel2 === reel3) {
        // ALL MATCH!
        const payouts = {
          '🍒': 2,
          '🍋': 3,
          '🍊': 5,
          '🍇': 8,
          '🔔': 15,
          '💎': 50,
          '7️⃣': 100,
          '⭐': 500
        };
        
        const multiplier = payouts[reel1] || 2;
        winAmount = betAmount * multiplier;
        
        if (reel1 === '⭐') {
          isJackpot = true;
          player.casino.jackpotsHit++;
        }

        message = isJackpot 
          ? `🎊 ✨ JACKPOT!!! ✨ 🎊\n\nYou hit the MEGA jackpot!`
          : `🎉 WINNER! 🎉\n\nTriple ${reel1}! ${multiplier}x payout!`;

      } else if (reel1 === reel2 || reel2 === reel3 || reel1 === reel3) {
        // TWO MATCH
        winAmount = Math.floor(betAmount * 0.5);
        message = `💫 Minor Win! 💫\n\nTwo symbols match!`;
      } else if (require('../../rpg/utils/CasinoBoost').luckyBreak(0.56)) {
        // Push #97: +20% win rate — the reels nudge into a minor win
        winAmount = Math.floor(betAmount * 0.5);
        message = `🍀 LUCKY NUDGE! 🍀\n\nThe reels settle on a pair!`;
      } else {
        // NO MATCH
        winAmount = -betAmount;
        message = `❌ No luck this time...`;
      }
      winAmount = winAmount > 0 ? require('../../rpg/utils/CasinoBoost').boostWin(winAmount, player) : winAmount; // Push #97: +40% winnings, Pro ×2

      // Update Nexus
      updatePlayerNexus(player, winAmount, saveDatabase);
      // Log casino transaction
      if (winAmount > 0) {
        logTransaction(player, { type: 'casino_win', amount: winAmount, currency: '💠', note: `${game} +${winAmount} 💠` });
        DC.trackProgress(player, 'casino_win', 1);
        try { const BP2=require('../../rpg/utils/BattlePass'); BP2.addPassXP(player,'casino_win'); } catch(e) {}
        try{if(winAmount>0)require('./weekly').trackWeeklyProgress(player,'earn_gold',winAmount);}catch(e){}
      } else if (winAmount < 0) {
        logTransaction(player, { type: 'casino_loss', amount: Math.abs(winAmount), currency: '💠', note: `${game} -${Math.abs(winAmount)} 💠` });
        // Losing money in the casino costs 10-20 aura.
        _auraHit = 10 + Math.floor(Math.random() * 11);
        player.aura = Math.max(0, (player.aura || 0) - _auraHit);
      }
      DC.trackProgress(player, 'casino_play', 1);
      
      // Update stats
      player.casino.gamesPlayed++;
      if (winAmount > 0) {
        player.casino.totalWon += winAmount;
        if (winAmount > player.casino.biggestWin) {
          player.casino.biggestWin = winAmount;
        }
      } else {
        player.casino.totalLost += Math.abs(winAmount);
      }

      saveDatabase();

      const result = `${FRAME}
🎰 SLOT MACHINE 🎰
${FRAME}

┏━━━━━━━━━━━━━┓
┃  ${reel1}  ${reel2}  ${reel3}  ┃
┗━━━━━━━━━━━━━┛

${message}

${FRAME}
💠 Bet: ${betAmount} Nexus
${winAmount >= 0 ? `💵 Won: ${winAmount} Nexus` : `💸 Lost: ${Math.abs(winAmount)} Nexus · 🌀 Aura \u2212${_auraHit}`}
💼 Balance: ${(player.gold || 0).toLocaleString()} 💠 Nexus
${FRAME}${isJackpot ? '\n🏆 JACKPOT WINNER! 🏆' : ''}`;

      // ── Multi-message fan-out: header → spinning → reels → verdict ──
      return sock.sendMessage(chatId, {
        sections: [
          {
            text: [
              `${FRAME}`,
              `🎰 *SLOT MACHINE* 🎰`,
              `${FRAME}`,
              ``,
              `💠 Wager: ${betAmount.toLocaleString()} Nexus`,
              `${FRAME}`,
            ].join('\n'),
          },
          { text: '🎰 *Spinning the reels…*' },
          {
            text: [
              `┏━━━━━━━━━━━━━┓`,
              `┃  ${reel1}  ${reel2}  ${reel3}  ┃`,
              `┗━━━━━━━━━━━━━┛`,
            ].join('\n'),
          },
          {
            text: [
              `${FRAME}`,
              message,
              ``,
              `💠 Bet: ${betAmount.toLocaleString()} Nexus`,
              winAmount >= 0
                ? `💵 Won: +${winAmount.toLocaleString()} Nexus`
                : `💸 Lost: ${Math.abs(winAmount).toLocaleString()} Nexus · 🌀 Aura \u2212${_auraHit}`,
              `💼 Balance: *${(player.gold || 0).toLocaleString()}* 💠 Nexus`,
              ...(pro ? [`📊 Lifetime: +${UI.num(player.casino.totalWon)} / -${UI.num(player.casino.totalLost)}`] : []),
              isJackpot ? `\n🏆 *JACKPOT WINNER!* 🏆` : '',
              `${FRAME}`,
            ].filter(Boolean).join('\n'),
          },
        ],
      }, { quoted: msg });
    }

    // ============================================
    // GAME 2: BLACKJACK 🃏
    // ============================================
    if (game === 'blackjack' || game === 'bj') {
      const cards = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      const suits = ['♠️', '♥️', '♣️', '♦️'];

      function drawCard() {
        const card = cards[Math.floor(Math.random() * cards.length)];
        const suit = suits[Math.floor(Math.random() * suits.length)];
        return { card, suit, display: `${card}${suit}` };
      }

      function calculateScore(hand) {
        let score = 0;
        let aces = 0;

        for (const c of hand) {
          if (c.card === 'A') {
            aces++;
            score += 11;
          } else if (['J', 'Q', 'K'].includes(c.card)) {
            score += 10;
          } else {
            score += parseInt(c.card);
          }
        }

        while (score > 21 && aces > 0) {
          score -= 10;
          aces--;
        }

        return score;
      }

      // Deal initial cards
      const playerHand = [drawCard(), drawCard()];
      const dealerHand = [drawCard(), drawCard()];

      const playerScore = calculateScore(playerHand);
      const dealerScore = calculateScore(dealerHand);

      let result = '';
      let winAmount = 0;

      // Check for blackjack (21 with 2 cards)
      const playerBlackjack = playerScore === 21 && playerHand.length === 2;
      const dealerBlackjack = dealerScore === 21 && dealerHand.length === 2;

      if (playerBlackjack && dealerBlackjack) {
        result = '🤝 Push! Both have Blackjack!';
        winAmount = 0;
      } else if (playerBlackjack) {
        result = '🎊 BLACKJACK! 🎊';
        winAmount = Math.floor(betAmount * 2.5);
      } else if (dealerBlackjack) {
        result = '😢 Dealer has Blackjack!';
        winAmount = -betAmount;
      } else if (playerScore > 21) {
        result = '💥 BUST! You went over 21!';
        winAmount = -betAmount;
      } else if (dealerScore > 21) {
        result = '🎉 Dealer BUSTS! You win!';
        winAmount = betAmount * 2;
      } else if (playerScore > dealerScore) {
        result = '✅ You beat the dealer!';
        winAmount = betAmount * 2;
      } else if (playerScore < dealerScore) {
        result = '❌ Dealer wins!';
        winAmount = -betAmount;
      } else {
        result = '🤝 Push! Tie game!';
        winAmount = 0;
      }
      if (winAmount < 0 && require('../../rpg/utils/CasinoBoost').luckyBreak(0.42)) { result = '🍀 LUCKY DRAW! The dealer fumbles — you win!'; winAmount = betAmount * 2; } // Push #97: +20% win rate
      winAmount = winAmount > 0 ? require('../../rpg/utils/CasinoBoost').boostWin(winAmount, player) : winAmount; // Push #97: +40% winnings, Pro ×2

      // Update Nexus
      updatePlayerNexus(player, winAmount, saveDatabase);
      // Log casino transaction
      if (winAmount > 0) {
        logTransaction(player, { type: 'casino_win', amount: winAmount, currency: '💠', note: `${game} +${winAmount} 💠` });
        DC.trackProgress(player, 'casino_win', 1);
        try { const BP2=require('../../rpg/utils/BattlePass'); BP2.addPassXP(player,'casino_win'); } catch(e) {}
        try{if(winAmount>0)require('./weekly').trackWeeklyProgress(player,'earn_gold',winAmount);}catch(e){}
      } else if (winAmount < 0) {
        logTransaction(player, { type: 'casino_loss', amount: Math.abs(winAmount), currency: '💠', note: `${game} -${Math.abs(winAmount)} 💠` });
        // Losing money in the casino costs 10-20 aura.
        _auraHit = 10 + Math.floor(Math.random() * 11);
        player.aura = Math.max(0, (player.aura || 0) - _auraHit);
      }
      DC.trackProgress(player, 'casino_play', 1);
      
      // Update stats
      player.casino.gamesPlayed++;
      if (winAmount > 0) {
        player.casino.totalWon += winAmount;
        if (winAmount > player.casino.biggestWin) {
          player.casino.biggestWin = winAmount;
        }
      } else if (winAmount < 0) {
        player.casino.totalLost += Math.abs(winAmount);
      }

      saveDatabase();

      const output = `${FRAME}
🃏 BLACKJACK 🃏
${FRAME}

👤 YOUR HAND (${playerScore})
   ${playerHand.map(c => c.display).join(' ')}

🎩 DEALER HAND (${dealerScore})
   ${dealerHand.map(c => c.display).join(' ')}

${FRAME}
${result}
${FRAME}
💠 Bet: ${betAmount} Nexus
${winAmount > 0 ? `💵 Won: ${winAmount} Nexus` : winAmount < 0 ? `💸 Lost: ${Math.abs(winAmount)} Nexus · 🌀 Aura \u2212${_auraHit}` : `➖ No change`}
💼 Balance: ${(player.gold || 0).toLocaleString()} 💠 Nexus
${FRAME}`;

      // ── Multi-message fan-out: header → deal → reveal → verdict ──
      return sock.sendMessage(chatId, {
        sections: [
          {
            text: [
              `${FRAME}`,
              `🃏 *BLACKJACK* 🃏`,
              `${FRAME}`,
              ``,
              `💠 Wager: ${betAmount.toLocaleString()} Nexus`,
              `${FRAME}`,
            ].join('\n'),
          },
          { text: '🃏 *Dealing the cards…*' },
          {
            text: [
              `👤 *YOUR HAND* (${playerScore})`,
              `   ${playerHand.map(c => c.display).join('  ')}`,
              ``,
              `🎩 *DEALER HAND* (${dealerScore})`,
              `   ${dealerHand.map(c => c.display).join('  ')}`,
            ].join('\n'),
          },
          {
            text: [
              `${FRAME}`,
              result,
              ``,
              `💠 Bet: ${betAmount.toLocaleString()} Nexus`,
              winAmount > 0
                ? `💵 Won: +${winAmount.toLocaleString()} Nexus`
                : winAmount < 0
                  ? `💸 Lost: ${Math.abs(winAmount).toLocaleString()} Nexus · 🌀 Aura \u2212${_auraHit}`
                  : `➖ No change`,
              `💼 Balance: *${(player.gold || 0).toLocaleString()}* 💠 Nexus`,
              ...(pro ? [`📊 Lifetime: +${UI.num(player.casino.totalWon)} / -${UI.num(player.casino.totalLost)}`] : []),
              `${FRAME}`,
            ].join('\n'),
          },
        ],
      }, { quoted: msg });
    }

    // ============================================
    // GAME 3: ROULETTE 🎡
    // ============================================
    if (game === 'roulette' || game === 'roul') {
      const choice = args[2]?.toLowerCase();
      
      if (!choice) {
        return sock.sendMessage(chatId, { 
          text: `${FRAME}
🎡 ROULETTE 🎡
${FRAME}
📌 HOW TO PLAY
/casino roulette [bet] [choice]

🎯 CHOICES:
${FRAME}
red - Red numbers (2x)
black - Black numbers (2x)
odd - Odd numbers (2x)
even - Even numbers (2x)
1-36 - Specific number (36x!)
${FRAME}
📝 EXAMPLES:
/casino roulette 100 red
/casino roulette 200 17
/casino roulette 50 odd
${FRAME}`
        }, { quoted: msg });
      }

      // Spin the wheel (0-36)
      const spin = Math.floor(Math.random() * 37);
      
      const redNumbers = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
      const isRed = redNumbers.includes(spin);
      const isBlack = spin !== 0 && !isRed;
      const isOdd = spin % 2 === 1;
      const isEven = spin !== 0 && spin % 2 === 0;

      let won = false;
      let multiplier = 0;

      // Check win conditions
      if (choice === 'red' && isRed) {
        won = true;
        multiplier = 2;
      } else if (choice === 'black' && isBlack) {
        won = true;
        multiplier = 2;
      } else if (choice === 'odd' && isOdd) {
        won = true;
        multiplier = 2;
      } else if (choice === 'even' && isEven) {
        won = true;
        multiplier = 2;
      } else if (!isNaN(parseInt(choice))) {
        const chosenNumber = parseInt(choice);
        if (chosenNumber >= 0 && chosenNumber <= 36 && chosenNumber === spin) {
          won = true;
          multiplier = 36;
        }
      }

      let _luck = false;
      if (!won && require('../../rpg/utils/CasinoBoost').luckyBreak(!isNaN(parseInt(choice)) ? 1 / 37 : 18 / 37)) { won = true; _luck = true; multiplier = !isNaN(parseInt(choice)) ? 36 : 2; } // Push #97: +20% win rate
      let winAmount = won ? betAmount * multiplier : -betAmount;
      winAmount = winAmount > 0 ? require('../../rpg/utils/CasinoBoost').boostWin(winAmount, player) : winAmount; // Push #97: +40% winnings, Pro ×2

      // Update Nexus
      updatePlayerNexus(player, winAmount, saveDatabase);
      // Log casino transaction
      if (winAmount > 0) {
        logTransaction(player, { type: 'casino_win', amount: winAmount, currency: '💠', note: `${game} +${winAmount} 💠` });
        DC.trackProgress(player, 'casino_win', 1);
        try { const BP2=require('../../rpg/utils/BattlePass'); BP2.addPassXP(player,'casino_win'); } catch(e) {}
        try{if(winAmount>0)require('./weekly').trackWeeklyProgress(player,'earn_gold',winAmount);}catch(e){}
      } else if (winAmount < 0) {
        logTransaction(player, { type: 'casino_loss', amount: Math.abs(winAmount), currency: '💠', note: `${game} -${Math.abs(winAmount)} 💠` });
        // Losing money in the casino costs 10-20 aura.
        _auraHit = 10 + Math.floor(Math.random() * 11);
        player.aura = Math.max(0, (player.aura || 0) - _auraHit);
      }
      DC.trackProgress(player, 'casino_play', 1);
      
      // Update stats
      player.casino.gamesPlayed++;
      if (winAmount > 0) {
        player.casino.totalWon += winAmount;
        if (winAmount > player.casino.biggestWin) {
          player.casino.biggestWin = winAmount;
        }
      } else {
        player.casino.totalLost += Math.abs(winAmount);
      }

      saveDatabase();

      const color = spin === 0 ? '🟢' : isRed ? '🔴' : '⚫';

      const output = `${FRAME}
🎡 ROULETTE 🎡
${FRAME}

🎲 SPINNING...

     ${color} ${spin} ${color}

${FRAME}
Your bet: ${choice}
Result: ${spin} (${spin === 0 ? 'Green' : isRed ? 'Red' : 'Black'})

${won ? `🎉 YOU WIN! ${multiplier}x payout! 🎉` : `❌ Better luck next time!`}
${FRAME}
💠 Bet: ${betAmount} Nexus
${winAmount > 0 ? `💵 Won: ${winAmount} Nexus` : `💸 Lost: ${Math.abs(winAmount)} Nexus · 🌀 Aura \u2212${_auraHit}`}
💼 Balance: ${(player.gold || 0).toLocaleString()} 💠 Nexus
${FRAME}`;

      // ── Multi-message fan-out: header → spin → ball drops → verdict ──
      return sock.sendMessage(chatId, {
        sections: [
          {
            text: [
              `${FRAME}`,
              `🎡 *ROULETTE* 🎡`,
              `${FRAME}`,
              ``,
              `🎯 Your Bet: *${choice}*`,
              `💠 Wager: ${betAmount.toLocaleString()} Nexus`,
              `${FRAME}`,
            ].join('\n'),
          },
          { text: '🎲 *Spinning the wheel…*' },
          {
            text: [
              ``,
              `      ${color}  *${spin}*  ${color}`,
              ``,
              `Result: *${spin}* (${spin === 0 ? 'Green' : isRed ? 'Red' : 'Black'})`,
            ].join('\n'),
          },
          {
            text: [
              `${FRAME}`,
              won ? `🎉 *YOU WIN!* ${multiplier}x payout!` : `❌ *Better luck next time!*`,
              ``,
              `💠 Bet: ${betAmount.toLocaleString()} Nexus`,
              winAmount > 0
                ? `💵 Won: +${winAmount.toLocaleString()} Nexus`
                : `💸 Lost: ${Math.abs(winAmount).toLocaleString()} Nexus · 🌀 Aura \u2212${_auraHit}`,
              `💼 Balance: *${(player.gold || 0).toLocaleString()}* 💠 Nexus`,
              ...(pro ? [`📊 Lifetime: +${UI.num(player.casino.totalWon)} / -${UI.num(player.casino.totalLost)}`] : []),
              `${FRAME}`,
            ].join('\n'),
          },
        ],
      }, { quoted: msg });
    }

    // ============================================
    // GAME 4: DICE 🎲
    // ============================================
    if (game === 'dice') {
      const prediction = args[2]?.toLowerCase(); // over/under
      const target = parseInt(args[3]);

      if (!prediction || !target || target < 1 || target > 99) {
        return sock.sendMessage(chatId, { 
          text: `${FRAME}
🎲 DICE GAME 🎲
${FRAME}
📌 HOW TO PLAY
/casino dice [bet] [over/under] [number]

🎯 Predict if roll is OVER or UNDER target

${FRAME}
📝 EXAMPLES:
/casino dice 100 over 50
   (Win if roll > 50)

/casino dice 200 under 75
   (Win if roll < 75)
${FRAME}
⚠️ Target must be 1-99
💠 Higher risk = Higher payout!
${FRAME}`
        }, { quoted: msg });
      }

      if (!['over', 'under'].includes(prediction)) {
        return sock.sendMessage(chatId, { 
          text: '❌ Choose "over" or "under"!' 
        }, { quoted: msg });
      }

      // Roll dice (1-100)
      const roll = Math.floor(Math.random() * 100) + 1;
      
      let won = false;
      if (prediction === 'over' && roll > target) won = true;
      if (prediction === 'under' && roll < target) won = true;

      // Strict inequality: for UNDER N only rolls 1 through N-1 win.
      // This is the base chance; casino boosts also affect actual returns.
      const winChance = prediction === 'over' ? (100 - target) / 100 : (target - 1) / 100;
      const multiplier = 0.98 / winChance;

      // A lucky break rescues a losing roll; don't claim the roll matched.
      let lucky = false;
      if (!won && require('../../rpg/utils/CasinoBoost').luckyBreak(winChance)) { won = true; lucky = true; }
      let winAmount = won ? Math.max(betAmount + 1, Math.floor(betAmount * multiplier)) : -betAmount;
      winAmount = winAmount > 0 ? require('../../rpg/utils/CasinoBoost').boostWin(winAmount, player) : winAmount; // Push #97: +40% winnings, Pro ×2

      // Update Nexus
      updatePlayerNexus(player, winAmount, saveDatabase);
      // Log casino transaction
      if (winAmount > 0) {
        logTransaction(player, { type: 'casino_win', amount: winAmount, currency: '💠', note: `${game} +${winAmount} 💠` });
        DC.trackProgress(player, 'casino_win', 1);
        try { const BP2=require('../../rpg/utils/BattlePass'); BP2.addPassXP(player,'casino_win'); } catch(e) {}
        try{if(winAmount>0)require('./weekly').trackWeeklyProgress(player,'earn_gold',winAmount);}catch(e){}
      } else if (winAmount < 0) {
        logTransaction(player, { type: 'casino_loss', amount: Math.abs(winAmount), currency: '💠', note: `${game} -${Math.abs(winAmount)} 💠` });
        // Losing money in the casino costs 10-20 aura.
        _auraHit = 10 + Math.floor(Math.random() * 11);
        player.aura = Math.max(0, (player.aura || 0) - _auraHit);
      }
      DC.trackProgress(player, 'casino_play', 1);
      
      // Update stats
      player.casino.gamesPlayed++;
      if (winAmount > 0) {
        player.casino.totalWon += winAmount;
        if (winAmount > player.casino.biggestWin) {
          player.casino.biggestWin = winAmount;
        }
      } else {
        player.casino.totalLost += Math.abs(winAmount);
      }

      saveDatabase();

      const output = `${FRAME}
🎲 DICE GAME 🎲
${FRAME}

🎯 Your Bet: ${prediction.toUpperCase()} ${target}

🎲 ROLLING...

     🎲 ${roll} 🎲

${FRAME}
${won ? (lucky ? `🍀 LUCKY BREAK! Roll missed, but your bet wins!` : `✅ YOU WIN! Roll is ${prediction} ${target}!`) : `❌ YOU LOSE! Roll is not ${prediction} ${target}!`}
${FRAME}
💠 Bet: ${betAmount} Nexus
🎰 Multiplier: ${multiplier.toFixed(2)}x
${winAmount > 0 ? `💵 Won: ${winAmount} Nexus` : `💸 Lost: ${Math.abs(winAmount)} Nexus · 🌀 Aura \u2212${_auraHit}`}
💼 Balance: ${(player.gold || 0).toLocaleString()} 💠 Nexus
${FRAME}`;

      // ── Multi-message fan-out: header → roll suspense → result → payout ──
      // Each section arrives as its own WhatsApp message with a brief
      // stagger, so the player sees the dice tumble in instead of one
      // wall-of-text card.
      return sock.sendMessage(chatId, {
        sections: [
          {
            text: [
              `${FRAME}`,
              `🎲 *DICE GAME* 🎲`,
              `${FRAME}`,
              ``,
              `🎯 Your Bet: *${prediction.toUpperCase()} ${target}*`,
              `💠 Wager: ${betAmount.toLocaleString()} Nexus`,
              `${FRAME}`,
            ].join('\n'),
          },
          { text: '🎲 *Rolling…*' },
          {
            text: [
              `🎲 *Result:*`,
              ``,
              `      *${roll}*`,
              ``,
              `Target was *${prediction.toUpperCase()} ${target}*`,
            ].join('\n'),
          },
          {
            text: [
              `${FRAME}`,
              won
                ? `✅ *YOU WIN!*`
                : `❌ *YOU LOSE!*`,
              won
                ? (lucky ? `🍀 Lucky break! The roll missed, but your bet wins.` : `Roll is ${prediction} ${target} — payout locked in!`)
                : `Roll is not ${prediction} ${target} — better luck next time.`,
              ``,
              `🎰 Multiplier: ${multiplier.toFixed(2)}x`,
              winAmount > 0
                ? `💵 Won: +${winAmount.toLocaleString()} Nexus`
                : `💸 Lost: ${Math.abs(winAmount).toLocaleString()} Nexus · 🌀 Aura \u2212${_auraHit}`,
              `💼 Balance: *${(player.gold || 0).toLocaleString()}* 💠 Nexus`,
              ...(pro ? [`📊 Lifetime: +${UI.num(player.casino.totalWon)} / -${UI.num(player.casino.totalLost)}`] : []),
              `${FRAME}`,
            ].join('\n'),
          },
        ],
      }, { quoted: msg });
    }

    return sock.sendMessage(chatId, { 
      text: '❌ Invalid game! Use /casino to see available games.' 
    }, { quoted: msg });
  }
};

// /bypass hook: drop this module's in-memory cooldown for one user.
// Returns true when something was actually cleared.
function resetCooldownsFor(jid) {
  try {
    let n = 0;
    for (const k of lastPlayTime.keys()) {
      if (k === jid || k.startsWith(`${jid}:`)) { lastPlayTime.delete(k); n++; }
    }
    return n > 0;
  } catch (e) { return false; }
}
module.exports.resetCooldownsFor = resetCooldownsFor;
