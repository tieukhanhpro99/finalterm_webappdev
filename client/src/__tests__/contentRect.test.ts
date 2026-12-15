import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clientToNormalized,
  computeContentRect,
  normalizedToCanvas,
} from '../lib/contentRect.js';

describe('Shared contentRect coordinate mapping (Image / MP4 / Neko)', () => {
  it('computes letterbox rect for 16:9 media inside a tall mobile portrait container', () => {
    // 360x640 phone screen displaying 1280x720 (16:9) video -> width 360, height 202.5, centered vertically
    const rect = computeContentRect(360, 640, 1280, 720);
    assert.equal(rect.x, 0);
    assert.equal(rect.width, 360);
    assert.ok(Math.abs(rect.height - 202.5) < 0.01);
    assert.ok(Math.abs(rect.y - (640 - 202.5) / 2) < 0.01);
  });

  it('computes pillarbox rect for 9:16 portrait image inside 1280x720 desktop stage', () => {
    const rect = computeContentRect(1280, 720, 720, 1280);
    assert.equal(rect.y, 0);
    assert.equal(rect.height, 720);
    assert.equal(rect.width, 405);
    assert.equal(rect.x, (1280 - 405) / 2);
  });

  it('round-trips normalized points accurately across laptop and mobile sizes', () => {
    const laptopRect = computeContentRect(1000, 700, 1920, 1080);
    const mobileRect = computeContentRect(390, 844, 1920, 1080);

    // Draw at center of content on laptop -> normalized (0.5, 0.5)
    const pt = clientToNormalized(
      laptopRect.x + laptopRect.width * 0.25,
      laptopRect.y + laptopRect.height * 0.75,
      { left: 0, top: 0 },
      laptopRect
    );
    assert.ok(pt);
    assert.ok(Math.abs(pt.x - 0.25) < 0.001);
    assert.ok(Math.abs(pt.y - 0.75) < 0.001);

    // Project onto mobile screen
    const onMobile = normalizedToCanvas(pt, mobileRect);
    assert.ok(Math.abs(onMobile.x - (mobileRect.x + mobileRect.width * 0.25)) < 0.01);
    assert.ok(Math.abs(onMobile.y - (mobileRect.y + mobileRect.height * 0.75)) < 0.01);
  });
});
