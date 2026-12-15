// Runs one drill at a time: waits for the mouse to be captured, counts down,
// times the drill, pauses when the mouse is released (Esc) and hands back the
// result. `play()` returns a promise, so warmups and the sens finder can just
// `await` drills one after another.

import { SCENARIOS } from './scenarios.js';
import * as sfx from './audio.js';

export class Runner {
  constructor(engine, view) {
    this.e = engine;
    this.view = view;
    this.state = 'idle'; // idle | waiting | countdown | running | paused
    this.scn = null;
    this.step = null;
    this.resolve = null;
    engine.onFrame = (dt) => this.tick(dt);
    engine.onShoot = () => {
      if (this.state === 'running') this.scn.shoot();
    };
    engine.onLockChange = (locked) => this.lockChanged(locked);
  }

  get active() {
    return this.state !== 'idle';
  }

  /**
   * step: { id, duration, radPerCount, label, sub?, hint?, countdown? }
   * Resolves with the drill result, or null if the player quit.
   */
  play(step) {
    if (this.active) this.quit();
    return new Promise((resolve) => {
      this.step = step;
      this.resolve = resolve;
      this.scn = new SCENARIOS[step.id].cls(this.e);
      this.started = false;
      this.elapsed = 0;
      this.e.radPerCount = step.radPerCount;
      this.e.setIdle(false);
      this.e.resetAim();
      this.scn.prepare?.(); // builds cover so it's visible during the countdown
      this.view.showPlay(step);
      if (this.e.locked) {
        this.countdown(step.countdown ?? 3);
      } else {
        this.state = 'waiting';
        this.view.overlay('start', step);
      }
    });
  }

  countdown(seconds) {
    this.state = 'countdown';
    this.count = seconds;
    this.shown = Math.ceil(seconds);
    this.view.overlay('countdown', this.step, this.shown);
    sfx.tick();
  }

  tick(dt) {
    if (this.state === 'countdown') {
      this.count -= dt;
      const n = Math.ceil(this.count);
      if (this.count <= 0) {
        this.state = 'running';
        this.view.overlay(null);
        if (!this.started) {
          this.started = true;
          this.scn.start();
        }
        sfx.go();
      } else if (n !== this.shown) {
        this.shown = n;
        this.view.overlay('countdown', this.step, n);
        sfx.tick();
      }
    } else if (this.state === 'running') {
      const { duration } = this.step;
      const d = Math.min(dt, duration - this.elapsed);
      this.elapsed += d;
      this.scn.update(d);
      this.view.hud(duration - this.elapsed, this.scn.hud(duration));
      if (this.elapsed >= duration - 1e-9) this.finish();
    }
  }

  finish() {
    this.state = 'idle';
    const result = this.scn.result(this.step.duration);
    this.scn.end();
    sfx.done();
    const resolve = this.resolve;
    this.resolve = null;
    resolve(result);
  }

  quit() {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.scn?.end();
    this.e.unlock();
    const resolve = this.resolve;
    this.resolve = null;
    resolve?.(null);
  }

  lockChanged(locked) {
    if (locked) {
      if (this.state === 'waiting') this.countdown(this.step.countdown ?? 3);
      else if (this.state === 'paused') this.countdown(2);
    } else if (this.state === 'running' || this.state === 'countdown') {
      this.state = 'paused';
      this.view.overlay('paused', this.step);
    }
  }
}
