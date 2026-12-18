import { useEffect, useRef, useState } from 'react';
import { speakScript, type AudioScript } from '../ai/audioOverview';
import { cancelSpeech, defaultSynth, defaultUtterance, showSpeechControls, useSpeechVoices } from '../speech';
import '../styles/audio.css';

/**
 * An audio overview played in the browser: the script's lines, read aloud
 * by two voices. Hidden altogether where the browser has no speech voices
 * (speech.ts), so no dead control is left on screen.
 */
export default function AudioOverviewPlayer({ script }: { script: AudioScript }) {
  const speech = useSpeechVoices();
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(-1);
  const stopRef = useRef(false);

  useEffect(() => {
    stopRef.current = false;
    return () => {
      stopRef.current = true;
      cancelSpeech();
    };
  }, []);

  const visible = showSpeechControls(speech);
  useEffect(() => {
    if (!visible && playing) {
      stopRef.current = true;
      cancelSpeech();
      setPlaying(false);
      setCurrent(-1);
    }
  }, [visible, playing]);

  if (!visible) return null;

  const stop = () => {
    stopRef.current = true;
    cancelSpeech();
    setPlaying(false);
    setCurrent(-1);
  };

  const play = () => {
    stopRef.current = false;
    setCurrent(-1);
    const started = speakScript(
      script,
      defaultSynth(),
      defaultUtterance,
      (index) => {
        if (!stopRef.current) setCurrent(index);
      },
      () => {
        if (!stopRef.current) {
          setPlaying(false);
          setCurrent(-1);
        }
      }
    );
    setPlaying(started);
    if (!started) setCurrent(-1);
  };

  return (
    <section className="audio-overview" aria-label={`Audio overview: ${script.title}`}>
      <p className="audio-overview-title">{script.title}</p>
      <div className="audio-overview-controls">
        {playing ? (
          <button type="button" className="btn btn-outline btn-sm" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" onClick={play}>
            Play audio overview
          </button>
        )}
        <span className="meta" role="status">
          {playing ? 'Playing…' : 'Read aloud by your browser. Nothing is sent anywhere.'}
        </span>
      </div>
      <ol className="audio-overview-lines">
        {script.lines.map((line, i) => (
          <li key={i} className={`audio-overview-line${i === current ? ' is-speaking' : ''}`}>
            <span className="audio-speaker" aria-hidden="true">
              {line.speaker}:
            </span>
            <span className="sr-only">{line.speaker === 'A' ? 'Host: ' : 'Guest: '}</span>
            {line.text}
          </li>
        ))}
      </ol>
    </section>
  );
}
