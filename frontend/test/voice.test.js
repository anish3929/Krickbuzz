import test from 'node:test';
import assert from 'node:assert/strict';
import { listenForQuestion, speechRecognition } from '../src/voice.js';

test('uses supported recognition implementation or allows typed fallback', () => {
  assert.equal(speechRecognition({}), null);
  assert.equal(speechRecognition({ webkitSpeechRecognition: class Legacy {} }).name, 'Legacy');
});

test('places only final speech in the editable draft and handles permission failures', () => {
  let instance;
  class MockRecognition {
    constructor() { instance = this; }
    start() { this.started = true; }
    stop() { this.onend(); }
    abort() { this.aborted = true; }
  }
  const observed = [];
  const session = listenForQuestion(MockRecognition, {
    onQuestion: text => observed.push(text), onError: error => observed.push(error), onEnd: () => observed.push('end')
  });
  assert.equal(instance.started, true);
  assert.equal(instance.lang, 'en-IN');
  instance.onresult({ results: [{ isFinal: false, 0: { transcript: 'partial' } }] });
  instance.onresult({ results: [{ isFinal: true, 0: { transcript: 'Who is the top scorer?' } }] });
  instance.onerror({ error: 'not-allowed' });
  session.stop();
  assert.deepEqual(observed, ['Who is the top scorer?', 'Microphone access was denied. You can type your question.', 'end']);
  session.dispose();
  assert.equal(instance.aborted, true);
  assert.equal(instance.onresult, null);
});
