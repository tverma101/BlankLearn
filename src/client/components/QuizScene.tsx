import { useLayoutEffect, useRef } from 'react';
import type { SceneTopic } from '../../core/scene-topic';
import { canMove } from '../motion';
import { paintPlants, paintScene, sceneSize, type Scene } from '../quizScene';

const GROW_MS = 2600;

/** The picture behind a quiz's result page, with `plants` growing on its hills. It says nothing, so nothing reads it out. */
export default function QuizScene({ scene, topic, plants }: { scene: Scene; topic: SceneTopic | null; plants: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const hills = useRef<HTMLCanvasElement>(null);
  const { width, height } = sceneSize(scene, Math.min(2, Math.ceil(window.devicePixelRatio || 1)));
  // Before the first paint, so the page never shows without its picture.
  useLayoutEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (context) paintScene(context, scene, topic);
  }, [scene, topic, width]);
  useLayoutEffect(() => {
    const el = hills.current;
    const context = el?.getContext('2d');
    if (!el || !context) return;
    const paint = (time: number) => {
      // A narrow screen shows only the right side of the picture, and everything grows where it can be seen.
      const across = el.clientWidth / Math.max(el.clientWidth / 1280, el.clientHeight / 800) / 1280;
      paintPlants(context, scene, plants, time, 1 - (across || 1));
    };
    const grown = () => paint(1);
    let frame = 0;
    if (canMove() && document.documentElement.dataset.calm === undefined) {
      let from = 0;
      const step = (now: number) => {
        from ||= now;
        const time = Math.min(1, (now - from) / GROW_MS);
        paint(time);
        if (time < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    } else grown();
    const resized = () => {
      cancelAnimationFrame(frame);
      grown();
    };
    window.addEventListener('resize', resized);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resized);
    };
  }, [scene, plants, width]);
  return (
    <>
      <canvas ref={canvas} className="quiz-scene" width={width} height={height} aria-hidden="true" />
      {plants > 0 && <canvas ref={hills} className="quiz-scene quiz-plants" width={width} height={height} aria-hidden="true" />}
    </>
  );
}
