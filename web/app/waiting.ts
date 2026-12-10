// The finished live demo: an account that paid, blocked, held, was approved by its owner and frozen by its guardian.
export const finishedDemo = '0x8AFDd0CCFDC4bC4a19500e316Aad3c1d065CC087'
export const finishedDemoHref = `?account=${finishedDemo}&demo=1`

// Elapsed time beside a network step, with plain notes once it runs long.
export class Waiter {
  #root: HTMLElement
  #timer?: ReturnType<typeof setInterval>
  #started = 0
  #phase = ''

  constructor(id: string) { this.#root = document.getElementById(id)! }

  get running() { return this.#timer !== undefined }

  start() {
    this.stop()
    this.#started = Date.now()
    this.#root.hidden = false
    this.#tick()
    this.#timer = setInterval(() => this.#tick(), 1_000)
  }

  stop() {
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#phase = ''
    this.#root.hidden = true
    this.#root.querySelector('.wait-note')!.replaceChildren()
  }

  #tick() {
    const seconds = Math.floor((Date.now() - this.#started) / 1_000)
    this.#root.querySelector('.wait-time')!.textContent = `${seconds} s, usually 20 to 40 s.`
    const phase = seconds >= 120 ? 'stuck' : seconds >= 60 ? 'slow' : ''
    if (phase === this.#phase) return
    this.#phase = phase
    const note = this.#root.querySelector('.wait-note')!
    if (phase === 'slow') note.textContent = 'Still working: the network can be slow.'
    else if (phase === 'stuck') {
      const demo = document.createElement('a')
      demo.href = finishedDemoHref
      demo.textContent = 'see a finished demo'
      note.replaceChildren('This is taking longer than usual. Keep waiting, or ', demo, '.')
    } else note.replaceChildren()
  }
}
