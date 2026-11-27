const outcomes = {
  paid: {
    merchant: 'Corner Café',
    amount: '0.05',
    status: 'Paid',
    reason: 'An approved shop, within your 0.25 tUSD8 payment limit.',
  },
  blocked: {
    merchant: 'Unapproved recipient',
    amount: '0.05',
    status: 'Blocked',
    reason: 'The wallet blocked this payment because the address is outside your approved shop list.',
  },
  approval: {
    merchant: 'BookNook',
    amount: '0.50',
    status: 'Needs approval',
    reason: 'This payment is over your 0.25 tUSD8 limit. It waits for your vault key approval.',
  },
}

const receipt = document.querySelector('#receipt')
const merchant = document.querySelector('#merchant')
const amount = document.querySelector('#payment-amount')
const status = document.querySelector('#payment-status')
const reason = document.querySelector('#payment-reason')
const buttons = document.querySelectorAll('[data-outcome]')

for (const button of buttons) {
  button.addEventListener('click', () => {
    const state = button.dataset.outcome
    if (receipt.dataset.state === state) return
    const payment = outcomes[state]
    receipt.dataset.state = state
    merchant.textContent = payment.merchant
    amount.textContent = payment.amount
    status.textContent = payment.status
    reason.textContent = payment.reason

    for (const option of buttons) {
      option.setAttribute('aria-pressed', String(option === button))
    }

    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      receipt.getAnimations().forEach((animation) => animation.cancel())
      receipt.animate(
        [{ opacity: 0.65, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 180, easing: 'ease-out' },
      )
    }
  })
}

document.querySelector('[data-demo-link]').addEventListener('click', () => {
  document.querySelector('#receipt-preview').focus({ preventScroll: true })
})
