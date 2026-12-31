// Tests for web/hoverutil.js: where a hover card sits, and the zone that keeps it open.
const test = require('node:test');
const assert = require('node:assert');
const h = require('../web/hoverutil.js');

const box = (left, top, w, hgt) => ({ left, top, right: left + w, bottom: top + hgt });
const VIEW = { w: 1280, h: 800 };
const AVATAR = box(20, 300, 32, 32), CARD = box(60, 300, 340, 260);

test('place puts the card beside its anchor, level with it', () => {
  assert.deepStrictEqual(h.place(AVATAR, { w: 340, h: 260 }, VIEW, 'right'), { x: 60, y: 300, side: 'right' });
  assert.deepStrictEqual(h.place(box(400, 40, 120, 30), { w: 340, h: 260 }, VIEW, 'bottom'), { x: 400, y: 78, side: 'bottom' });
});

test('place keeps the card inside the viewport and flips when its side has no room', () => {
  const low = h.place(box(20, 700, 32, 32), { w: 340, h: 260 }, VIEW, 'right');
  assert.deepStrictEqual(low, { x: 60, y: 536, side: 'right' });
  const far = h.place(box(1200, 300, 32, 32), { w: 340, h: 260 }, VIEW, 'right');
  assert.deepStrictEqual(far, { x: 852, y: 300, side: 'left' });
  const tight = h.place(box(100, 10, 32, 32), { w: 340, h: 260 }, { w: 300, h: 200 }, 'right');
  assert.deepStrictEqual({ x: tight.x, y: tight.y }, { x: 4, y: 4 });
});

test('place puts the card below or above its anchor when neither side has room, and says when nothing fits (W134c)', () => {
  // a Board card at 412, 360 and 380 wide: its 320px hover card fits neither right nor left of it
  const CARDS = [
    ['412: below the card', box(98, 165, 150, 160), 'right', { w: 412, h: 900 }, { x: 88, y: 333, side: 'bottom' }],
    ['360: below, clamped inside the window', box(98, 165, 150, 160), 'right', { w: 360, h: 900 }, { x: 36, y: 333, side: 'bottom' }],
    ['380: above the card near the window\'s foot', box(98, 700, 150, 160), 'right', { w: 380, h: 900 }, { x: 56, y: 572, side: 'top' }],
    ['412: clamped in from its right but clear of the anchor, kept beside it', box(44, 300, 40, 40), 'right', { w: 412, h: 900 }, { x: 88, y: 300, side: 'right' }],
    ['a card asked below, with no room below or above: beside it', box(40, 100, 100, 760), 'bottom', { w: 1280, h: 900 }, { x: 148, y: 100, side: 'right' }],
    ['no room anywhere off the anchor: none, clamped on the side asked', box(0, 0, 412, 900), 'right', { w: 412, h: 900 }, { x: 88, y: 4, side: null }],
  ];
  for (const [label, anchor, side, view, want] of CARDS) assert.deepStrictEqual(h.place(anchor, { w: 320, h: 120 }, view, side), want, label);
});

test('inZone holds on the anchor, on the card and on the way between them', () => {
  const held = { anchor: { x: 36, y: 316 }, gap: { x: 56, y: 316 }, card: { x: 200, y: 500 }, diagonal: { x: 50, y: 400 }, cardEdge: { x: 404, y: 300 } };
  const lost = { below: { x: 20, y: 420 }, above: { x: 36, y: 250 }, left: { x: 5, y: 316 }, farRight: { x: 420, y: 316 }, underCard: { x: 200, y: 580 } };
  for (const [name, p] of Object.entries(held)) assert.strictEqual(h.inZone(p, AVATAR, CARD), true, name);
  for (const [name, p] of Object.entries(lost)) assert.strictEqual(h.inZone(p, AVATAR, CARD), false, name);
  assert.strictEqual(h.inZone(null, AVATAR, CARD), false);
});

test('inZone covers the way to a card that was clamped away from its anchor', () => {
  const anchor = box(20, 700, 32, 32), card = box(60, 536, 340, 260);
  assert.strictEqual(h.inZone({ x: 56, y: 650 }, anchor, card), true);
  assert.strictEqual(h.inZone({ x: 30, y: 600 }, anchor, card), false);
});

test('toCard keeps the card only on the straight way into it: past the anchor edge that faces it', () => {
  const NEXT = box(20, 340, 32, 32);
  const cases = [
    // [name, point, anchor, card, kept]
    ['the gap between avatar and card', { x: 56, y: 316 }, AVATAR, CARD, true],
    ['heading down-right to the card', { x: 58, y: 360 }, AVATAR, CARD, true],
    ['on the anchor itself', { x: 36, y: 316 }, AVATAR, CARD, false],
    ['the gap to the next avatar', { x: 36, y: 336 }, AVATAR, CARD, false],
    ['on the next avatar', { x: 36, y: 356 }, AVATAR, CARD, false],
    ['left of the rail', { x: 10, y: 316 }, AVATAR, CARD, false],
    ['far past the card', { x: 420, y: 316 }, AVATAR, CARD, false],
    ['a tab with its card below: under the tab', { x: 450, y: 74 }, box(400, 40, 120, 30), box(400, 78, 340, 200), true],
    ['a tab with its card below: beside the tab', { x: 530, y: 55 }, box(400, 40, 120, 30), box(400, 78, 340, 200), false],
    ['a card flipped to the left', { x: 1196, y: 316 }, box(1200, 300, 32, 32), box(852, 300, 340, 260), true],
    ['no pointer', null, AVATAR, CARD, false],
  ];
  for (const [name, p, anchor, card, kept] of cases) assert.strictEqual(h.toCard(p, anchor, card), kept, name);
  assert.strictEqual(h.inZone({ x: 36, y: 336 }, AVATAR, CARD), true, 'the zone alone would keep the card over the gap to the next avatar');
  assert.ok(h.toCard({ x: 30, y: 345 }, AVATAR, CARD) === false && h.inRect({ x: 30, y: 345 }, NEXT), 'nor on the next avatar');
});

test('the open delay is a short rest; just after a card closed the next one opens at once', () => {
  assert.ok(h.OPEN_DELAY >= 100 && h.OPEN_DELAY <= 300);
  assert.ok(h.WARM > h.OPEN_DELAY);
});
