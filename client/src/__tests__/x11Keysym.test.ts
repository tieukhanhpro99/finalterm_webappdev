import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { domKeyToX11Keysym } from '../lib/x11Keysym.js';

describe('domKeyToX11Keysym', () => {
  it('maps printable ASCII characters directly', () => {
    assert.equal(domKeyToX11Keysym({ key: 'a' }), 0x0061);
    assert.equal(domKeyToX11Keysym({ key: 'A' }), 0x0041);
    assert.equal(domKeyToX11Keysym({ key: ' ' }), 0x0020);
    assert.equal(domKeyToX11Keysym({ key: '/' }), 0x002f);
  });

  it('maps special navigation, editing, modifier and function keys', () => {
    assert.equal(domKeyToX11Keysym({ key: 'Enter' }), 0xff0d);
    assert.equal(domKeyToX11Keysym({ key: 'Backspace' }), 0xff08);
    assert.equal(domKeyToX11Keysym({ key: 'ArrowDown' }), 0xff54);
    assert.equal(domKeyToX11Keysym({ key: 'Control' }), 0xffe3);
    assert.equal(domKeyToX11Keysym({ key: 'F5' }), 0xffc2);
  });

  it('maps non-ASCII Unicode characters to 0x01000000 | codePoint', () => {
    const cp = 'ế'.codePointAt(0)!;
    assert.equal(domKeyToX11Keysym({ key: 'ế' }), 0x01000000 | cp);
  });

  it('returns null for unrecognized multi-char dead/unknown keys', () => {
    assert.equal(domKeyToX11Keysym({ key: 'Unidentified' }), null);
    assert.equal(domKeyToX11Keysym({ key: 'Dead' }), null);
  });
});
