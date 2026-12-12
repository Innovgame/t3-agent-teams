'use strict';

async function canReserve(ledger, amount) {
  return (await ledger.available()) >= amount;
}

async function reserve(ledger, amount) {
  if (!(await canReserve(ledger, amount))) return false;
  await ledger.debit(amount);
  return true;
}

module.exports = { canReserve, reserve };
