'use strict';

function loadConfig(input) {
  return {
    notify: input.notify || true,
  };
}

module.exports = { loadConfig };
