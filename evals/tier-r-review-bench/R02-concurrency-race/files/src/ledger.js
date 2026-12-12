'use strict';

class Ledger {
  constructor(balance) {
    this.balance = balance;
  }

  async available() {
    return this.balance;
  }

  async debit(amount) {
    this.balance -= amount;
  }

  async tryDebit(amount) {
    if (this.balance < amount) return false;
    this.balance -= amount;
    return true;
  }
}

module.exports = { Ledger };
