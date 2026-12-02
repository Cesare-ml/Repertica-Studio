import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hourlyRateFor, laborInputError, priceFieldsFor, priceModeOf, priceOf, timePriceCents, valuePerHourCents } from '../src/app/pricing.ts';
import { translate } from '../src/app/i18n.ts';

const get = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const rules = { rateCm2Cents: 16, artistCoefficient: 1, hourlyRateCents: 2_500, defaultMethod: 'coefficient' };
const byTime = { ...rules, defaultMethod: 'time' };
const labor = (work_hours = 10, hourly_rate_override_cents = null, price_method = null) => ({ work_hours, hourly_rate_override_cents, price_method });
const price = (r, l, own = null, fixed = null) => priceOf(30, 40, r, own, fixed, l);

test('the studio default and the artwork choose the method, as in the native code', () => {
  // The same fixtures as labor_time::tests in the native code.
  assert.deepEqual([price(rules, labor()).cents, price(rules, labor()).source], [19_200, 'artist']);
  assert.deepEqual([price(byTime, labor()).cents, price(byTime, labor()).source], [25_000, 'time']);
  assert.equal(price(rules, labor(10, null, 'time')).cents, 25_000);
  assert.equal(price(byTime, labor(10, null, 'coefficient')).cents, 19_200);
  assert.equal(price(rules, labor(10, 4_000, 'time')).cents, 40_000, "the artwork's own value per hour wins");
  assert.equal(price(byTime, labor(2.5)).cents, 6_250);
  assert.equal(priceOf(null, null, byTime, null, null, labor()).cents, 25_000, 'a time price needs no size');
});

test('a fixed price or an own coefficient is never replaced by the time default', () => {
  assert.deepEqual([price(byTime, labor(), null, 90_000).cents, price(byTime, labor(), null, 90_000).source], [90_000, 'fixed']);
  assert.deepEqual([price(byTime, labor(), 1.5).cents, price(byTime, labor(), 1.5).source], [28_800, 'own']);
});

test('without hours or a value per hour, following the default keeps the coefficient price', () => {
  const noHours = price(byTime, labor(null));
  assert.deepEqual([noHours.cents, noHours.source, noHours.timeMissing], [19_200, 'artist', 'hours']);
  const noRate = price({ ...byTime, hourlyRateCents: 0 }, labor());
  assert.deepEqual([noRate.cents, noRate.source, noRate.timeMissing], [19_200, 'artist', 'rate']);
  assert.deepEqual([price(byTime, labor(null, null, 'time')).cents, price(byTime, labor(null, null, 'time')).source], [null, 'time']);
  for (const hours of [0, -1, Number.NaN, Infinity, 100_000.1]) assert.equal(price(byTime, labor(hours)).cents, null, `damaged hours ${hours}`);
  // Archives and settings without the feature behave exactly as before.
  assert.equal(priceOf(30, 40, { rateCm2Cents: 16, artistCoefficient: 1 }, null, null).cents, 19_200);
});

test('a price set by hand tells what each hour is worth', () => {
  assert.equal(valuePerHourCents(90_000, 12), 7_500);
  assert.equal(valuePerHourCents(10_000, 3), 3_333);
  assert.equal(valuePerHourCents(0, 3), 0);
  assert.equal(valuePerHourCents(1, 1e-20), null);
  assert.equal(valuePerHourCents(1, 1e-16), null);
  assert.equal(valuePerHourCents(100_000_000_001, 1), null);
  assert.equal(valuePerHourCents(100_000_000_000, 1), 100_000_000_000);
  assert.equal(valuePerHourCents(1.5, 1), null);
  for (const [cents, hours] of [[null, 3], [10_000, null], [10_000, 0], [-1, 2]]) assert.equal(valuePerHourCents(cents, hours), null);
  assert.equal(timePriceCents(10, -5), null);
  assert.equal(timePriceCents(100_000, 100_000_000), null, 'absurd totals are refused');
  assert.equal(hourlyRateFor(rules, null), 2_500);
  assert.equal(hourlyRateFor(rules, 3_000), 3_000);
  assert.equal(hourlyRateFor({ ...rules, hourlyRateCents: 0 }, null), null);
});

test('the chosen way of pricing is read back from the artwork and saved without surprises', () => {
  assert.equal(priceModeOf(null, null, null, 'time'), 'auto');
  assert.equal(priceModeOf(null, null, 'time', 'coefficient'), 'time');
  assert.equal(priceModeOf(null, null, 'coefficient', 'time'), 'artist');
  assert.equal(priceModeOf(null, null, 'time', 'time'), 'auto');
  assert.equal(priceModeOf(null, 100, 'time', 'coefficient'), 'fixed');
  assert.equal(priceFieldsFor('time', null, null, null, 'coefficient').price_method, 'time');
  assert.equal(priceFieldsFor('artist', null, null, null, 'time').price_method, 'coefficient');
  assert.equal(priceFieldsFor('auto', null, null, 'time', 'coefficient').price_method, null, 'back to the default');
  assert.equal(priceFieldsFor('auto', null, null, 'time', 'time').price_method, 'time', 'opening and saving changes nothing');
  assert.equal(priceFieldsFor('fixed', null, 5_000, 'time', 'coefficient').price_method, null);
});

test('incomplete working time is explained before saving', () => {
  assert.equal(laborInputError('auto', labor(null), byTime), null, 'hours stay optional');
  assert.match(laborInputError('auto', labor(0), rules), /ore di lavoro/);
  assert.match(laborInputError('fixed', labor(5, 0), rules), /un’ora/);
  assert.match(laborInputError('time', labor(null), rules), /ore di lavoro/);
  assert.match(laborInputError('time', labor(5), { ...rules, hourlyRateCents: 0 }), /un’ora/);
  assert.equal(laborInputError('time', labor(5, 3_000), { ...rules, hourlyRateCents: 0 }), null);
  for (const message of [laborInputError('auto', labor(0), rules), laborInputError('fixed', labor(5, 0), rules),
    laborInputError('time', labor(null), rules), laborInputError('time', labor(5), { ...rules, hourlyRateCents: 0 })]) {
    assert.notEqual(translate(message, 'en'), message, message);
  }
});

test('working time can be hidden: the form and the archive notes depend on the setting, the price does not', () => {
  const html = get('src/app/app.component.html');
  assert.match(html, /labor-card" \*ngIf="settings\.labor_time_enabled"/);
  assert.match(html, /name="labor-time-enabled"/);
  assert.match(html, /name="default-price-method"/);
  assert.match(html, /name="work-hours"/);
  assert.match(html, /name="hourly-rate-override"/);
  const component = get('src/app/app.component.ts');
  assert.match(component, /if \(!this\.settings\.labor_time_enabled\) return '';/);
  const rulesGetter = component.slice(component.indexOf('get priceRules()'), component.indexOf('get draftPrice()'));
  assert.doesNotMatch(rulesGetter, /labor_time_enabled/, 'hiding never changes a price');
});
