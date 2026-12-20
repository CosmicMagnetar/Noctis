import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shapePhrase } from '../src/core/tts.js';

test('local speech fades abrupt waveform edges without attenuating the phrase body', () => {
  const phrase = shapePhrase(new Float32Array(2400).fill(0.5), 24000,
    { text: 'Ready?', voice: 'kai', emotion: 'neutral' });
  assert.equal(phrase[0], 0);
  assert.equal(phrase.at(-1), 0);
  assert.equal(phrase[36], 0.25);
  assert.equal(phrase.at(-37), 0.25);
  assert.equal(phrase[72], 0.5);
  assert.equal(phrase.at(-73), 0.5);
});
