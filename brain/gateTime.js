'use strict';
function localDay(now) {
  const d = new Date(now), p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
module.exports = { localDay };
