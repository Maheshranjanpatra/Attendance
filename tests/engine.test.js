'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Engine = require('../js/engine.js');

test('8 present and 2 absent gives 80 percent', () => {
  const result = Engine.calculateAttendance(8, 2, 0, true);
  assert.equal(result.conducted, 10);
  assert.equal(result.effectivePresent, 8);
  assert.equal(result.percentage, 80);
  assert.equal(result.hasData, true);
});

test('OD counts as present when enabled', () => {
  assert.equal(Engine.calculateAttendance(6, 2, 2, true).percentage, 80);
});

test('OD remains conducted but is excluded from attended when disabled', () => {
  const result = Engine.calculateAttendance(6, 2, 2, false);
  assert.equal(result.conducted, 10);
  assert.equal(result.effectivePresent, 6);
  assert.equal(result.percentage, 60);
});

test('no conducted classes is represented as no data', () => {
  assert.deepEqual(Engine.calculateAttendance(0, 0, 0), {
    percentage: 0, conducted: 0, effectivePresent: 0, hasData: false
  });
});

test('100 percent target is unreachable after an absence', () => {
  const result = Engine.calculateClassesNeeded(9, 1, 0, 100, true);
  assert.equal(result.reachable, false);
  assert.equal(result.classesNeeded, Infinity);
});

test('attendance above target is safe and requires no recovery classes', () => {
  const needed = Engine.calculateClassesNeeded(9, 1, 0, 75, true);
  assert.equal(needed.classesNeeded, 0);
  assert.equal(Engine.getSeverity(90, 75, needed).level, 'SAFE');
});

test('below-target attendance with a reachable recovery plan is RECOVERY', () => {
  const needed = Engine.calculateClassesNeeded(5, 5, 0, 75, true);
  assert.equal(needed.reachable, true);
  assert.ok(needed.classesNeeded <= Engine.RECOVERY_CAP);
  assert.equal(Engine.getSeverity(50, 75, needed).level, 'RECOVERY');
});

test('very large recovery requirement is critical', () => {
  const needed = Engine.calculateClassesNeeded(1, 99, 0, 75, true);
  assert.equal(Engine.getSeverity(1, 75, needed).level, 'CRITICAL');
});

test('OD policy is respected by recovery calculation', () => {
  const withOD = Engine.calculateClassesNeeded(6, 2, 2, 75, true);
  const withoutOD = Engine.calculateClassesNeeded(6, 2, 2, 75, false);
  assert.equal(withOD.classesNeeded, 0);
  assert.ok(withoutOD.classesNeeded > 0);
});

test('cancelled classes do not contribute to aggregate totals', () => {
  const result = Engine.aggregateRecords([
    { status: 'PRESENT' }, { status: 'ABSENT' }, { status: 'CANCELLED' }
  ], true);
  assert.equal(result.conducted, 2);
  assert.equal(result.percentage, 50);
});

test('projected attendance includes future planned absences and OD policy', () => {
  const result = Engine.calculateProjectedAttendance(8, 2, 0, 5, 1, 0, true);
  assert.equal(result.conducted, 15);
  assert.equal(result.percentage, 80);
});
