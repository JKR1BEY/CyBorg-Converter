'use strict';

const { cancelError } = require('./ytdlp');

/** عدد محدود من المهام مع بعض، والباقي بالدور (الأول فالأول). */
class Slots {
  constructor(max) {
    this.free = max;
    this.waiting = [];
  }

  /**
   * @param {AbortSignal} signal الإلغاء وهو بالدور بيشيله منه
   * @param {(place: number) => void} [onWait] مكانه بالدور (1 = التالي)، وبتنادى كل ما تغيّر
   * @returns {Promise<() => void>} بتحرّر المكان، والنداء المكرر ما بيأثر
   */
  take(signal, onWait = () => {}) {
    if (signal.aborted) return Promise.reject(cancelError());
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve(this.releaser());
    }
    return new Promise((resolve, reject) => {
      const turn = { onWait, start: () => {
        signal.removeEventListener('abort', leave);
        resolve(this.releaser());
      } };
      const leave = () => {
        this.waiting = this.waiting.filter((t) => t !== turn);
        this.tell();
        reject(cancelError());
      };
      signal.addEventListener('abort', leave, { once: true });
      this.waiting.push(turn);
      onWait(this.waiting.length);
    });
  }

  releaser() {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.waiting.shift();
      if (!next) {
        this.free += 1;
        return;
      }
      next.start();
      this.tell();
    };
  }

  tell() {
    this.waiting.forEach((turn, i) => turn.onWait(i + 1));
  }
}

module.exports = { Slots };
