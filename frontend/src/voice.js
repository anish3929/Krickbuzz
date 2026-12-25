export function speechRecognition(browser = window) {
  return browser.SpeechRecognition || browser.webkitSpeechRecognition || null;
}

export function listenForQuestion(Recognition, { onQuestion, onError, onEnd }) {
  const recognition = new Recognition();
  recognition.lang = 'en-IN';
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = ({ results, resultIndex = 0 }) => {
    const text = Array.from(results).slice(resultIndex).filter(result => result.isFinal)
      .map(result => result[0]?.transcript?.trim()).filter(Boolean).join(' ');
    if (text) onQuestion(text.slice(0, 300));
  };
  recognition.onerror = ({ error }) => {
    if (error !== 'aborted') onError(error === 'not-allowed' || error === 'service-not-allowed'
      ? 'Microphone access was denied. You can type your question.'
      : 'Speech could not be recognized. Try again or type your question.');
  };
  recognition.onend = onEnd;
  recognition.start();
  return {
    stop: () => recognition.stop(),
    dispose: () => {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.abort();
    }
  };
}
