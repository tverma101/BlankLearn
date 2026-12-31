import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { wearLook } from '../appShared';
import { COLOURS, dress, hueName, hueTrack, lookShot, MAX_STRENGTH, startOwn, strengthTrack } from '../look';
import { hasRoundCorners, parseLook, type Appearance, type Look, type Settings } from '../settings';
import { Choice } from './Choice';
import { Row } from './SettingsRow';
import '../styles/look.css';

type SliderProps = { id: string; value: number; max: number; step: number; track: string; says: string; onSlide: (value: number) => void; onDone: () => void };

/** A slider that shows its colours. The page follows while it moves; `onDone` comes once, when it is let go. */
function ColourSlider({ id, value, max, step, track, says, onSlide, onDone }: SliderProps) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    // React's onChange fires on every step; the browser's own "change" waits for the end.
    const slider = input.current!;
    const finish = () => done.current();
    slider.addEventListener('change', finish);
    return () => slider.removeEventListener('change', finish);
  }, []);
  return (
    <input ref={input} id={id} type="range" className="look-slider" min={0} max={max} step={step} value={value} aria-valuetext={says} style={{ '--track': track } as CSSProperties} onChange={(event) => onSlide(Number(event.target.value))} />
  );
}

type Props = {
  settings: Settings;
  onChange: (settings: Settings) => void;
  appearance: Appearance;
  onAppearance: (next: Appearance) => void;
  theme: 'light' | 'dark';
};

/** Settings → Appearance: the theme, its colour, the picture behind the pages, the corners, the font and the size of notes. */
export default function AppearanceSettings({ settings, onChange, appearance, onAppearance, theme }: Props) {
  /** The look while a slider moves; it is saved when the slider is let go. */
  const [sliding, setSliding] = useState<Look | null>(null);
  const look = sliding ?? settings.look ?? {};
  const own = startOwn(look, theme);
  const corners = hasRoundCorners(settings) ? 'round' : 'square';
  const save = (next: Look) => {
    setSliding(null);
    onChange({ ...settings, look: parseLook(next) });
  };
  const slide = (change: Partial<Look>) => {
    const next: Look = { ...look, ...own, ...change };
    setSliding(next);
    wearLook(dress(next), false);
  };

  return (
    <section aria-label="Appearance">
      <Row label="Theme">
        <Choice<Appearance>
          name="theme"
          label="Theme"
          value={appearance}
          options={[
            { id: 'system', label: 'System' },
            { id: 'dark', label: 'Dark' },
            { id: 'light', label: 'Light' }
          ]}
          onChange={onAppearance}
        />
      </Row>
      <div className="look-colours" role="radiogroup" aria-label="Colour">
        {COLOURS.map(({ id, label }) => {
          const colour = id === 'evening' ? undefined : id;
          const shown: Look = { colour, picture: look.picture, ...(id === 'own' ? own : {}) };
          return (
            <label key={id} className={`look-tile${look.colour === colour ? ' is-on' : ''}`}>
              <input type="radio" name="look-colour" className="sr-only" checked={look.colour === colour} onChange={() => save({ ...look, ...(id === 'own' ? own : {}), colour })} />
              <span className="look-shot" style={lookShot(shown, theme) as CSSProperties} aria-hidden="true">
                <i />
              </span>
              {label}
            </label>
          );
        })}
      </div>
      {look.colour === 'own' && (
        <>
          <Row label="Colour" htmlFor="look-hue">
            <ColourSlider id="look-hue" value={own.hue} max={359} step={1} track={hueTrack()} says={hueName(own.hue)} onSlide={(hue) => slide({ hue })} onDone={() => save(look)} />
          </Row>
          <Row label="Strength" htmlFor="look-strength">
            <ColourSlider id="look-strength" value={own.strength} max={MAX_STRENGTH} step={0.05} track={strengthTrack(own.hue)} says={`${Math.round((own.strength / MAX_STRENGTH) * 100)}%`} onSlide={(strength) => slide({ strength })} onDone={() => save(look)} />
          </Row>
        </>
      )}
      <Row label="Background picture" htmlFor="look-picture">
        <input id="look-picture" className="switch" type="checkbox" checked={look.picture !== false} onChange={(event) => save({ ...look, picture: event.target.checked ? undefined : false })} />
      </Row>
      {look.picture !== false && (
        <Row label="Quiz results picture">
          <Choice<'-1' | '0' | '1' | '2'>
            name="look-scene"
            label="Quiz results picture"
            value={String(look.scene ?? -1) as '-1'}
            options={[
              { id: '-1', label: 'Mixed' },
              { id: '0', label: 'Landscape' },
              { id: '1', label: 'Dusk' },
              { id: '2', label: 'Pixel sky' }
            ]}
            onChange={(scene) => save({ ...look, scene: scene === '-1' ? undefined : Number(scene) })}
          />
        </Row>
      )}
      <Row label="Buttons and corners">
        <Choice<'square' | 'round'>
          name="look-corners"
          label="Buttons and corners"
          value={corners}
          options={[
            { id: 'square', label: 'Square' },
            { id: 'round', label: 'Round' }
          ]}
          onChange={(next) => save({ ...look, corners: next })}
        />
      </Row>
      <Row label="Font">
        <Choice<'standard' | 'easy' | 'serif'>
          name="look-font"
          label="Font"
          value={look.font ?? 'standard'}
          options={[
            { id: 'standard', label: 'Standard' },
            { id: 'easy', label: 'Easy to read' },
            { id: 'serif', label: 'Serif' }
          ]}
          onChange={(font) => save({ ...look, font: font === 'standard' ? undefined : font })}
        />
      </Row>
      <Row label="Text size in notes">
        <Choice<'normal' | 'large' | 'larger'>
          name="look-note-text"
          label="Text size in notes"
          value={look.noteText ?? 'normal'}
          options={[
            { id: 'normal', label: 'Normal' },
            { id: 'large', label: 'Large' },
            { id: 'larger', label: 'Larger' }
          ]}
          onChange={(noteText) => save({ ...look, noteText: noteText === 'normal' ? undefined : noteText })}
        />
      </Row>
      <Row label="Calm mode" hint="Pages open without sliding or bouncing." htmlFor="calm-mode">
        <input id="calm-mode" className="switch" type="checkbox" checked={settings.calm === true} onChange={(event) => onChange({ ...settings, calm: event.target.checked || undefined, look: { ...settings.look, corners } })} />
      </Row>
    </section>
  );
}
