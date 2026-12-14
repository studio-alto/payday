// Kept as module-level config (rather than a param on every fmt() call) so the ~30
// call sites across the app don't all need to thread the current rates through.
// App.jsx sets this from data.user on every render, before any screen reads fmt().
let rates = { USD: 4000, EUR: 4500 };

export function setExchangeRates(next) {
  rates = { ...rates, ...next };
}

import { hasCents } from './money';

export function fmt(amount, currency) {
  const n = amount || 0;
  const abs = Math.abs(n);
  const two = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  let symbol = '$';
  let digits;
  if (currency === 'USD') {
    digits = (abs / rates.USD).toLocaleString('en-US', two);
  } else if (currency === 'EUR') {
    symbol = '€';
    digits = (abs / rates.EUR).toLocaleString('en-US', two);
  } else if (hasCents(abs)) {
    digits = abs.toLocaleString('es-CO', two);
  } else {
    digits = Math.round(abs).toLocaleString('es-CO');
  }
  // The minus goes before the symbol (-$50.000), and never on an amount that rounds to zero.
  const sign = n < 0 && /[1-9]/.test(digits) ? '-' : '';
  return sign + symbol + digits;
}
