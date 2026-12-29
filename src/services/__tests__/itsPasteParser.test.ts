import { test } from 'node:test';
import assert from 'node:assert/strict';
import { birthYearIn, parseBulkTourPaste } from '../../utils/itsPasteParser.ts';
import type { Reservation } from '../../types';

const NOW = new Date().getFullYear();
const age = (year: number) => String(NOW - year);
const parse = (text: string, known: Partial<Reservation>[] = []) =>
  parseBulkTourPaste(text, known as Reservation[]).entries.map((e) => [e.itsId, e.applicantName, e.age]);

test('spreadsheet and portal rows: the year of birth gives the age, by heading or by itself', () => {
  assert.deepEqual(parse('ITS\tName\tYear of Birth\tGender\n30318214\tMulla Shabbir\t1990\tM\n20491822\tFatema Bai\t\tF'),
    [['30318214', 'Mulla Shabbir', age(1990)], ['20491822', 'Fatema Bai', '']]);
  assert.deepEqual(parse('ITS ID\tDate of Birth\tName\n30318214\t12/05/1990\tMulla Shabbir'), [['30318214', 'Mulla Shabbir', age(1990)]]);
  assert.deepEqual(parse('30318214\tMulla Shabbir\t1990\tM\t101\n20491822\tFatema Bai\t12-May-1985\tF\t101'),
    [['30318214', 'Mulla Shabbir', age(1990)], ['20491822', 'Fatema Bai', age(1985)]]);
  // Without a year, an age column still works and the family is not mistaken for anything.
  const [row] = parseBulkTourPaste('30318214\tMulla Shabbir\t48\tM\t101', []).entries;
  assert.deepEqual([row.age, row.family, row.birthYear], ['48', '101', undefined]);
});

test('plain lists: one record per line, several on a line, or one value per line', () => {
  const both = [['30318214', '', age(1990)], ['20491822', '', age(1985)]];
  assert.deepEqual(parse('30318214 1990\n20491822, 1985'), both);
  assert.deepEqual(parse('30318214 1990 20491822 1985'), both);
  assert.deepEqual(parse('1990 30318214 1985 20491822'), both);
  assert.deepEqual(parse('30318214\nMulla Shabbir\nMale\n1990\n20491822\nFatema Bai\nFemale\n1985'), both);
  assert.deepEqual(parse('30318214 - Mulla Shabbir (YOB: 1990)\nFatema Bai 20491822 born 1985'),
    [['30318214', 'Mulla Shabbir', age(1990)], ['20491822', 'Fatema Bai', age(1985)]]);
});

test('missing or unclear years leave the age blank, and other numbers are never taken for a year', () => {
  assert.deepEqual(parse('30318214\n19901985'), [['30318214', '', ''], ['19901985', '', '']]);
  // Which record the middle year belongs to cannot be told.
  assert.deepEqual(parse('30318214\n1990\n20491822'), [['30318214', '', ''], ['20491822', '', '']]);
  const unclear = ['Name 1990 1985', `NKERP/TOUR/${NOW}/1990`, `2 pax ${NOW + 1}`, '1850', '1990/1985', '12/05/90', `01-10-${NOW} 06-10-${NOW}`];
  assert.deepEqual(unclear.map((t) => birthYearIn(t)), unclear.map(() => null));
  // A travel date beside the year of birth, and a baby born this year.
  assert.equal(birthYearIn(`1990\t01-10-${NOW} 11:00 AM`), 1990);
  assert.deepEqual([birthYearIn(`YOB ${NOW}`), birthYearIn(`DOB: 3/2/${NOW}`), birthYearIn(`${NOW} 1990`)], [NOW, NOW, 1990]);
});

test('a known ITS keeps its saved age unless the paste has a year of birth', () => {
  const known = [{ itsId: '30318214', applicantName: 'Saved Name', age: 52 }];
  assert.deepEqual(parse('30318214', known), [['30318214', 'Saved Name', '52']]);
  assert.deepEqual(parse('30318214 1990', known), [['30318214', 'Saved Name', age(1990)]]);
});
