'use strict';

class LedgerSink {
  #balances;
  #journal = [];

  constructor(balances, authorize) {
    this.#balances = new Map(balances);
    this.authorize = authorize;
  }

  balance(account) {
    const value = this.#balances.get(account);
    if (value === undefined) throw new Error('Unknown account');
    return value;
  }

  async applyEntry(entry) {
    const { account, cents, id } = entry;
    const receipt = await this.authorize(entry);
    const available = this.balance(account);
    if (available < cents) throw new Error('Insufficient balance');

    const posting = {
      sequence: this.#journal.length + 1,
      account,
      reference: id,
      receipt,
      debit: cents,
      balance: available - cents,
    };
    this.#balances.set(account, posting.balance);
    this.#journal.push(Object.freeze(posting));
    return posting;
  }

  statement(account, after = 0) {
    return this.#journal.filter(row =>
      row.account === account && row.sequence > after);
  }
}

module.exports = { LedgerSink };
