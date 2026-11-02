'use strict';
const bank = require('./bank');
module.exports = {
  name: 'withdraw',
  aliases: ['with'],
  description: 'Withdraw Nexus or Mana Stones from your bank account',
  usage: '/withdraw <amount> [nexus|mana]',
  async execute(sock, msg, args, getDatabase, saveDatabase, sender) {
    return bank.execute(sock, msg, ['withdraw', ...args], getDatabase, saveDatabase, sender);
  },
};
