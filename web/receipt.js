// The receipt stack: one outcome in front, the other two behind. Tilts to the pointer or the phone.
const order = ['paid', 'blocked', 'approval']
const spoken = {
  paid: 'Paid: 0.01 tUSD8 to Demo report shop, within your 0.02 per-payment limit.',
  blocked: 'Blocked: 0.01 tUSD8 to an unknown address that is not on your shop list. No tokens moved.',
  approval: 'Held for you: 0.05 tUSD8 to Demo report shop, over your per-payment limit. It waits for your vault key.',
}

const status = document.querySelector('#receipt')
const receipts = document.querySelectorAll('.receipt[data-outcome]')
const buttons = document.querySelectorAll('button[data-outcome]')
const tray = document.querySelector('[data-tilt]')
const stage = document.querySelector('#receipt-preview')
const still = window.matchMedia('(prefers-reduced-motion: reduce)')

function bringForward(state) {
  const sequence = [state, ...order.filter((name) => name !== state)]
  for (const receipt of receipts) receipt.dataset.depth = String(sequence.indexOf(receipt.dataset.outcome))
  for (const option of buttons) option.setAttribute('aria-pressed', String(option.dataset.outcome === state))
  status.textContent = spoken[state]
}

for (const button of buttons) button.addEventListener('click', () => bringForward(button.dataset.outcome))
for (const receipt of receipts) receipt.addEventListener('click', () => bringForward(receipt.dataset.outcome))

// Tilt, adapted from a pointer-driven parallax card: rotation follows the pointer, eased back on leave.
const rest = { x: 6, y: -10 }
let frame = 0
function tilt(x, y) {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    tray.style.setProperty('--rx', `${x.toFixed(2)}deg`)
    tray.style.setProperty('--ry', `${y.toFixed(2)}deg`)
  })
}
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value))

if (tray && stage) {
  stage.addEventListener('pointermove', (event) => {
    if (still.matches || event.pointerType === 'touch') return
    const box = stage.getBoundingClientRect()
    const px = (event.clientX - box.left) / box.width - 0.5
    const py = (event.clientY - box.top) / box.height - 0.5
    tilt(rest.x - py * 14, rest.y + px * 20)
  })
  stage.addEventListener('pointerleave', () => tilt(rest.x, rest.y))
  // Android and desktop browsers send orientation without a prompt; iOS asks first, so it keeps the resting angle.
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission !== 'function') {
    window.addEventListener('deviceorientation', (event) => {
      if (still.matches || event.beta === null || event.gamma === null) return
      tilt(rest.x + clamp(event.beta - 45, 20) * 0.4, rest.y + clamp(event.gamma, 25) * 0.5)
    }, { passive: true })
  }
}
