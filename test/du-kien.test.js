import test from 'node:test';
import assert from 'node:assert/strict';
import { dayCost, shiftHours } from '../public-admin/du-kien.js';

test('dự kiến lương một ngày: theo ca, theo giờ (cả ca qua đêm), lương tháng', () => {
  const a = { start: '07:00', end: '12:00', pay: 150000 }, b = { start: '12:00', end: '17:00', pay: 0 }, night = { start: '22:00', end: '02:00', pay: 0 };
  assert.equal(shiftHours(night), 4);
  assert.equal(dayCost({ pay_type: 'ca', rate: 120000 }, [a, b]), 270000);      // ca chưa đặt tiền công thì lấy mức của người đó
  assert.equal(dayCost({ pay_type: 'gio', rate: 30000 }, [a, night]), 270000);
  assert.equal(dayCost({ pay_type: 'thang', rate: 7800000 }, [a, b], 26), 300000);
  assert.equal(dayCost({ pay_type: 'thang', rate: 7800000 }, []), 0);
});
