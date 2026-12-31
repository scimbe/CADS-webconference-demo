// A film stays a film even if the camera names the codec; nothing else becomes one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileType } from '../chatStore.js';

test('films are recognized by name when the type does not help', () => {
  assert.equal(fileType('video/avc', 'Film_20261231_161225_497.mp4'), 'video/mp4');
  assert.equal(fileType('', 'a.MOV'), 'video/quicktime');
  assert.equal(fileType('application/octet-stream', 'a.webm'), 'video/webm');
  assert.equal(fileType('video/mp4; codecs="avc1"', 'a'), 'video/mp4');
});

test('everything else keeps its type', () => {
  assert.equal(fileType('image/svg+xml', 'a.mp4'), 'image/svg+xml');
  assert.equal(fileType('text/html', 'a.mp4'), 'text/html');
  assert.equal(fileType('video/x-unknown', 'a.html'), 'video/x-unknown');
  assert.equal(fileType(undefined, 'a.pdf'), undefined);
});
