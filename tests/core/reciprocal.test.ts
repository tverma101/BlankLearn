import { describe, expect, it } from 'vitest';
import { matchTypedAnswer } from '../../src/core/study.js';
const cases = [
 ['Prophase occurs before metaphase during mitosis', 'Metaphase occurs after prophase during mitosis'],
 ['The G1 phase occurs before the S phase during the cell cycle', 'The S phase occurs after the G1 phase during the cell cycle'],
 ['The French Revolution occurred after the American Revolution', 'The American Revolution occurred before the French Revolution'],
 ['Positive charges attract negative charges', 'Negative charges attract positive charges'],
 ['Positive charges repel negative charges', 'Negative charges repel positive charges'],
 ['The membrane separates the inside from the outside of the cell', 'The membrane separates the outside from the inside of the cell'],
 ['The electron donor transfers an electron to the electron acceptor during the redox reaction', 'The electron acceptor receives an electron from the electron donor during the redox reaction'],
] as const;
describe('reciprocal relations', () => {
 it.each(cases)('accepts reciprocal %s', (a,b) => {
  expect(matchTypedAnswer(a,b,'definition').correct).toBe(true);
  expect(matchTypedAnswer(b,a,'definition').correct).toBe(true);
 });
 it.each([
  ['Prophase occurs before metaphase during mitosis', 'Metaphase occurs before prophase during mitosis'],
  ['The G1 phase occurs before the S phase during the cell cycle', 'The S phase occurs after the G2 phase during the cell cycle'],
  ['Positive charges attract negative charges', 'Negative charges repel positive charges'],
  ['The electron donor transfers an electron to the electron acceptor during the redox reaction', 'The electron donor receives an electron from the electron acceptor during the redox reaction'],
  ['The electron donor transfers 2 electrons to the electron acceptor during the redox reaction', 'The electron acceptor receives 3 electrons from the electron donor during the redox reaction'],
 ])('rejects a changed relation %s', (a,b) => {
  expect(matchTypedAnswer(a,b,'definition').correct).toBe(false);
  expect(matchTypedAnswer(b,a,'definition').correct).toBe(false);
 });
});
