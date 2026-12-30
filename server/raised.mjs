// What to write before raised text, in PDFs and on web pages. A wrong power is worse than a missing one, so
// "^" is only for a number after something that takes one; anything else is set apart or left as it was.
const BASE = [
  /(?<![\d.,])10$/, // 10^23
  /(?<![\d.,$€£¥₹]|[$€£¥₹]\s)\d{1,2}$/, // 2^10, never a year or a price
  /(?<!\p{L})\p{L}$/u, // x^2, m^2, s^-1
  /(?<!\p{L})(?:mc|cm|mm|km|nm|dm|µm|μm|ms|ft|yd|kg|mol|Hz|Pa)$/u,
  /\d\s?in$/, // inches, not the word
  /[)\]]$/,
];

/** @returns {'^' | ' ' | ''} `before` and `after` are the text touching the raised `run`. */
export function raisedMark(before, run, after) {
  // Only text that would otherwise run into what follows it needs a space.
  if (!/[\p{L}\p{N}.,;:!?)\]%"”’'*]$/u.test(before)) return '';
  // e^-x, 2^n and e^(n+1) must not close up: "e-x" is a subtraction and "2n" a product.
  if (!/\d/.test(run)) return /^(?:[[(&]|[+\-−–=].|[nxkijtT]$|i(?:π|&pi;|[a-z])$)/.test(run) || /^(?!lle$|ère$|ème$|ier$|eme$)\p{L}{3,}$/iu.test(run) ? ' ' : ''; // 5th, 180oC
  if (!/^(?:[+\-−–]?\d+|\d+[+\-−–])$/.test(run) || /^(?:[\/⁄]|&frasl;|&#8260;)/.test(after)) return ' ';
  if (/^0\d/.test(run) || /^\s?[$€£¥₹]/.test(after)) return ' '; // 9⁰⁰ o'clock, 12⁵⁰ €
  const charge = /[+\-−–]$/.test(run) && /[A-Z][a-z]?\d*$/.test(before); // Ca^2+, SO4^2-
  return charge || BASE.some(base => base.test(before)) ? '^' : ' ';
}
