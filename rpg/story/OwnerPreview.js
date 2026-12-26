'use strict';
// Isolated owner-only DM preview, deliberately separate from player progression.
const fs = require('fs');
const path = require('path');
const Perms = require('../../utils/permissions');
const Buttons = require('../../utils/buttons');
const ART = path.join(__dirname, '..', '..', 'assets', 'story');
const scenes = [
 { image:'forest.jpg', text:'*Chapter 1 — A World Beyond the Veil*\n\nLeaves whisper overhead. Sunlight filters through the branches in uneven patches. Somewhere nearby, a voice is counting under its breath.\n\n“Come on. This time, properly.”' },
 { image:'forest-zach.jpg', text:'A boy stands in the clearing, hands raised toward a knot of roots. They twitch—and then his concentration breaks. His spell flashes past you and narrowly misses.\n\n*???*: “Are you all right? I didn’t mean—actually, I did mean to do the spell. I didn’t mean to do it at you.”\n\nUse *.chat <your reply>* or *.story next*.' },
 { image:'forest-zach.jpg', text:'The boy pauses to make sure you can speak.\n\n*Zach*: “I’m Zach. You’re not from around here, are you? I know people who can explain things better than I can. I can take you to the council.”\n\nUse *.chat <your reply>* or *.story next*.' }
];
const HELP = '*ASTRA STORY PREVIEW* — owner-only, DM only\n\n*.story start* — start or resume the forest opening\n*.story next* — advance the preview\n*.story scene* — show the current scene again\n*Chat button* — tap, then type your message (or use *.chat <message>*)\n*.story reset confirm* — reset this preview only\n*.help* — show this menu\n\nThis is a small Chapter 1 preview, not the full story or combat. Chat uses limited scripted responses; no rewards or character progress are changed.';
function response(text, step) {
 const q=String(text||'').toLowerCase().trim();const name=step>=2?'Zach':'???';
 if (/\b(who are you|your name|what.*name)\b/.test(q)) return step>=2?'*Zach*: “Zach. I practice here when the roots will cooperate.”': '*???*: “I’m Zach. Sorry about the spell. Are you hurt?”';
 if (/\b(where|what place|what world|are we)\b/.test(q)) return `*${name}*: “You’re near Valmere, in Astra. I can show you the way into the city.”`;
 if (/\b(hurt|injur|pain|fine|okay|all right|alright)\b/.test(q)) return `*${name}*: “I’m glad you can answer. Take a moment if you need one.”`;
 if (/\b(spell|magic|aim|miss|root)\b/.test(q)) return `*${name}*: “The roots were moving that time! The part where the spell went past you was not the plan.”`;
 if (/\b(home|earth|why|how.*here|what happened)\b/.test(q)) return `*${name}*: “I don’t know how you got here. The council has helped people who arrived from other worlds; they may know more.”`;
 if (/\b(scared|afraid|fright|worry|confus|angry)\b/.test(q)) return `*${name}*: “That’s a lot to wake up to. We don’t have to run. I’ll stay here while you catch your breath.”`;
 if (/\b(council|go|lead|take me|help)\b/.test(q)) return `*${name}*: “I can take you to the council when you’re ready. It’s in Valmere.”`;
 return `*${name}*: “I’m listening. If you want, ask me about this place, the spell, or where we can go.”`;
}
// Images are sent separately from the control card so they remain visible even
// on WhatsApp clients that acknowledge but do not render native buttons.
async function show(sock,chatId,msg,scene, text=scene.text) {
 let image;
 try { image=await fs.promises.readFile(path.join(ART,scene.image)); } catch (_) {}
 if (image) await sock.sendMessage(chatId,{image,caption:text},{quoted:msg});
 else await sock.sendMessage(chatId,{text:text+'\n\n_[Preview artwork unavailable on this bot.]_'},{quoted:msg});
 const pairs=[['💬 Chat','.chat'],['➡️ Next','.story next']];
 try {
  await Buttons.sendButtons(sock,chatId,{text:'Choose an action:',buttons:Buttons.quickReplies(pairs),noMenuFallback:true},msg);
 } catch (_) {
  await sock.sendMessage(chatId,{text:'💬 Chat: .chat\n➡️ Next: .story next'},{quoted:msg});
 }
}
// Route only an explicitly armed owner's next plain-text DM. Commands and
// media are left alone by the caller, and pending input expires after 2 minutes.
function isPendingChat(db,sender,chatId,text,now=Date.now()) {
 if (!/@(?:s\.whatsapp\.net|lid)$/.test(String(chatId||''))) return false;
 if (!Perms.isBotOwner(db,sender)) return false;
 const state=db?.astraOwnerPreview?.[sender];
 return !!(state && state.step>=1 && state.chatUntil>now && String(text||'').trim());
}
async function handle(sock,msg,args,getDatabase,saveDatabase,sender) {
 const jid=String(msg?.key?.remoteJid||''); const db=getDatabase();
 if (!jid.endsWith('@s.whatsapp.net') && !jid.endsWith('@lid')) return; // no group output
 if (!Perms.isBotOwner(db,sender)) return; // fail silently; no owner-only content revealed
 const verb=String(args[0]||'help').toLowerCase(), rest=args.slice(1);
 if (verb==='help') return sock.sendMessage(jid,{text:HELP},{quoted:msg});
 const root=db.astraOwnerPreview || (db.astraOwnerPreview={});
 let state=root[sender];
 if (verb==='story') {
  if (state?.chatUntil) { delete state.chatUntil; await saveDatabase(); }
  const action=String(rest[0]||'start').toLowerCase();
  if (action==='reset') {
   if (rest[1]!=='confirm') return sock.sendMessage(jid,{text:'Type *.story reset confirm* to reset this preview only.'},{quoted:msg});
   delete root[sender]; await saveDatabase(); return sock.sendMessage(jid,{text:'Preview reset. Use *.story start* to begin again.'},{quoted:msg});
  }
  if (!['start','next','scene'].includes(action)) return sock.sendMessage(jid,{text:HELP},{quoted:msg});
  if (!state) { if(action!=='start') return sock.sendMessage(jid,{text:'Use *.story start* first.'},{quoted:msg}); state=root[sender]={step:0}; await saveDatabase(); }
  else if (action==='next') {
   if (state.step>=scenes.length-1) return sock.sendMessage(jid,{text:'That is the end of the current forest preview. More scenes and combat are not yet connected.'},{quoted:msg});
   state.step++;await saveDatabase();
  }
  if (!Number.isInteger(state.step)||state.step<0||state.step>=scenes.length) return sock.sendMessage(jid,{text:'Preview state could not be read. Use *.story reset confirm*.'},{quoted:msg});
  return show(sock,jid,msg,scenes[state.step]);
 }
 if (verb==='chat') {
  if (!state || state.step<1) return sock.sendMessage(jid,{text:'Start the story and advance until you meet someone before using *.chat*.'},{quoted:msg});
  const text=rest.join(' ').trim();
  if (!text) { state.chatUntil=Date.now()+120000; await saveDatabase(); return sock.sendMessage(jid,{text:'💬 Type your message now. Your next plain-text message within 2 minutes goes to the story. To cancel, use *.story scene*.'},{quoted:msg}); }
  if (state.chatUntil) { delete state.chatUntil; await saveDatabase(); }
  if (text.length>1000) return sock.sendMessage(jid,{text:'Keep your message under 1,000 characters.'},{quoted:msg});
  // Introducing himself via chat genuinely changes only this test's visible name.
  if (state.step===1 && /\b(who are you|your name|what.*name)\b/i.test(text)) { state.step=2;await saveDatabase(); }
  return show(sock,jid,msg,scenes[state.step],response(text,state.step));
 }
 return sock.sendMessage(jid,{text:HELP},{quoted:msg});
}
module.exports={handle,response,scenes,HELP,isPendingChat};
