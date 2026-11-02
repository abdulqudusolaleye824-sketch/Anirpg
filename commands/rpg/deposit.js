'use strict';
const bank = require('./bank');
module.exports = {
  name: 'deposit',
  aliases: ['depo'],
  description: 'Deposit Nexus or Mana Stones into your bank account',
  usage: '/deposit <amount> [nexus|mana]',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    return bank.execute(sock, msg, ['deposit', ...args], getDatabase, saveDatabase, sender);
  },
};
