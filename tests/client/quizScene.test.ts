import { describe, expect, it } from 'vitest';
import { paintPlants, SCENES, sceneFor, type Scene } from '../../src/client/quizScene';
import { parseLook } from '../../src/client/settings';

describe('quiz scenes', () => {
  it('gives a quiz the same scene every time, and shares the three out', () => {
    const count = new Map<string, number>();
    for (let i = 0; i < 300; i++) {
      const scene = sceneFor(`quiz${i.toString(36)}x`);
      expect(sceneFor(`quiz${i.toString(36)}x`)).toBe(scene);
      count.set(scene, (count.get(scene) ?? 0) + 1);
    }
    for (const scene of SCENES) expect(count.get(scene)).toBeGreaterThan(60);
  });

  it('keeps a chosen scene only when there is one', () => {
    expect(parseLook({ scene: 2 })).toEqual({ scene: SCENES.length - 1 });
    expect(parseLook({ scene: 0 })).toEqual({ scene: 0 });
    expect(parseLook({ scene: 3 })).toBeUndefined();
    expect(parseLook({ scene: 'dusk' })).toBeUndefined();
  });

  it('grows the same plants every time, from bare ground, and no more than the hills hold', () => {
    const strokes = (scene: Scene, count: number, time: number) => {
      const done: string[] = [];
      const note = (name: string) => (...at: number[]) => void done.push(`${name} ${at.map((v) => v.toFixed(2)).join(' ')}`);
      const context = { canvas: { width: 320 }, fillStyle: '', setTransform() {}, clearRect() {}, beginPath() {}, fill() {}, lineTo: note('line'), arc: note('arc'), fillRect: note('box') };
      paintPlants(context as unknown as CanvasRenderingContext2D, scene, count, time);
      return done;
    };
    for (const scene of SCENES) {
      expect(strokes(scene, 12, 0)).toEqual([]);
      expect(strokes(scene, 12, 1).length).toBeGreaterThan(strokes(scene, 3, 1).length);
      expect(strokes(scene, 12, 1)).toEqual(strokes(scene, 12, 1));
      expect(strokes(scene, 500, 1)).toEqual(strokes(scene, 20, 1));
    }
  });
});
