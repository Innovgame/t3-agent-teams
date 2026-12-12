'use strict';

async function readBalance(remote) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await remote.fetch();
    } catch (error) {
      if (attempt === 3) return remote.cached();
    }
  }
}

module.exports = { readBalance };
