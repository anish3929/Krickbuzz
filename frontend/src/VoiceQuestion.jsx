import { useEffect, useRef, useState } from 'react';
import { listenForQuestion, speechRecognition } from './voice';

export default function VoiceQuestion({ onQuestion, disabled }) {
  const active = useRef(null);
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState('');
  const Recognition = speechRecognition();

  useEffect(() => () => active.current?.dispose(), []);

  function toggle() {
    if (active.current) {
      active.current.stop();
      return;
    }
    setListening(true);
    setMessage('Listening…');
    let recognized = false;
    try {
      active.current = listenForQuestion(Recognition, {
        onQuestion: question => {
          recognized = true;
          onQuestion(question);
          setMessage('Question transcribed. Review it before sending.');
        },
        onError: error => { setMessage(error); },
        onEnd: () => {
          active.current = null;
          setListening(false);
          if (!recognized) setMessage(previous =>
            previous === 'Listening…' ? 'No speech detected. Try again or type your question.' : previous);
        }
      });
    } catch {
      active.current = null;
      setListening(false);
      setMessage('Speech recognition could not start. You can type your question.');
    }
  }

  if (!Recognition) return <p className="text-sm mc-muted">Voice input is unavailable in this browser. Type your question above.</p>;
  return (
    <div className="space-y-1">
      <button type="button" className="mc-button mc-button-secondary"
        aria-pressed={listening} onClick={toggle} disabled={disabled}>
        {listening ? 'Stop listening' : 'Speak question'}
      </button>
      <p className="text-sm mc-muted">Your browser may process speech through its speech service.</p>
      {message && <p className="text-sm" role="status">{message}</p>}
    </div>
  );
}
