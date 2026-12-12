'use strict';

function tagKey(value) {
  return value.trim().toLowerCase();
}

function distinctTags(values) {
  const seen = new Set();
  return values.filter(value => {
    const key = tagKey(value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

module.exports = { distinctTags };
