import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { getAddress, isAddress, parseUnits, zeroAddress, type Address, type Hash } from 'viem'
import { api, ApiError, confirm, loadConfig, type Config } from './demo-api.ts'
import { outcomeLabel, reasonText } from './activity.ts'
import { explorer } from './network.ts'
import { Waiter } from './waiting.ts'

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const show = (id: string, visible: boolean) => { el(id).hidden = !visible }
const text = (id: string, value: string) => { el(id).textContent = value }
const input = (id: string) => el<HTMLInputElement>(id)
const resumeKey = 'qb-onboarding-account'
const steps = ['basic', 'stranger', 'full'] as const
type Step = typeof steps[number]
type SetupKey = { ownerKeyHash: Hash; guardian: Address }
type Choice = { sessionKey: Address; hosted: boolean }
type Sponsorship = {
  account: Address; status: 'ready' | 'existing'; transactions: { created?: Hash; deposited?: Hash; funded?: Hash }
}
type SetupPending = Pick<Sponsorship, 'transactions'> & { step: keyof Sponsorship['transactions']; retryAfterMs: number }
type AgentPending = { userOpHash?: Hash; transactionHash?: Hash; retryAfterMs: number }
type Result = { outcome: 'Paid' | 'Blocked' | 'Queued'; ref: Hash; tx?: Hash; reason?: string; pendingId?: string }
type Report = { settlementTx: Hash; report: {
  settlementBlock: string; blockTime: string; transactionsInBlock: number
  blocks?: { number: string; gasUsed: string; transactions: number }[]
} }
type Limits = {
  sessionKey: Address; perPaymentCap: bigint; dailyCap: bigint; days: number; shop: Address
}
type App = {
  open: (account: Address) => void
  focus: (account: Address, id: bigint) => void
  allowance: (account: Address, limits: Limits) => Promise<Hash | undefined>
  layout: () => void
}
const stepIds = ['step-key', 'step-account', 'step-limits', 'step-trip', 'step-approve'] as const
const stepState = { complete: 'Completed', current: 'Current step', upcoming: 'Not started' } as const

function node<K extends keyof HTMLElementTagNameMap>(tag: K, value = '', className?: string) {
  const element = document.createElement(tag)
  element.textContent = value
  if (className) element.className = className
  return element
}

function proof(tx: Hash, label: string) {
  const link = node('a', label, 'text-link')
  link.href = `${explorer}/tx/${tx}`
  link.title = tx
  return link
}

function cap(value: string) {
  if (!/^\d{1,24}(\.\d{1,6})?$/.test(value)) throw new Error('Enter a tUSD8 amount with up to six decimal places.')
  const number = parseUnits(value, 6)
  if (number <= 0n || number >= 1n << 96n) throw new Error('Enter a positive spending limit within range.')
  return number
}

function reason(result: Result) {
  const index = result.outcome === 'Queued' ? ['None', 'OverPerPayment', 'OverDailyLimit'].indexOf(result.reason ?? '')
    : ['None', 'Frozen', 'NotAllowlisted', 'ZeroAmount', 'AmountTooLarge', 'QueueFull'].indexOf(result.reason ?? '')
  return result.outcome === 'Paid' || index < 1 ? '' : reasonText(result.outcome, index)
}

function reportContents(title: string, report: Report['report']) {
  const content = node('div', '', 'trip-report')
  content.append(node('h5', `${title} delivered`))
  const disclosure = node('details', '', 'disclosure')
  disclosure.append(node('summary', 'View report'))
  content.append(disclosure)
  const facts = node('dl')
  for (const [label, value] of [
    ['Settlement block', report.settlementBlock],
    ['Block time', new Date(report.blockTime).toLocaleString()],
    ['Transactions in block', String(report.transactionsInBlock)],
  ]) facts.append(node('dt', label), node('dd', value))
  disclosure.append(facts)
  if (report.blocks) {
    const samples = node('ul')
    for (const block of report.blocks) {
      const count = `${block.transactions} ${block.transactions === 1 ? 'transaction' : 'transactions'}`
      samples.append(node('li', `Block ${block.number}: ${count}, ${block.gasUsed} gas`))
    }
    disclosure.append(samples)
  }
  return content
}

export class Onboarding {
  #app: App
  #config?: Config
  #account?: Address
  #choice?: Choice
  #secretChoice?: Choice
  #key?: SetupKey
  #ready = false
  #canSign = false
  #agent?: Address
  #observedSession?: Address
  #working = false
  #allowance = false
  #results = new Map<Step, Result>()
  #delivered = new Set<Step>()
  #approvalTx?: Hash
  #proofs = new Set<Hash>()
  #finished = false
  #tryWait = new Waiter('try-wait')
  #tripWait = new Waiter('trip-wait')

  constructor(app: App, fallback: Address) {
    this.#app = app
    for (const id of ['read-only-demo', 'try-fallback']) {
      const link = el<HTMLAnchorElement>(id)
      link.href = `?account=${fallback}`
      // Viewing the example should not turn it into the visitor's own saved account.
      link.href += '&demo=1'
    }
    el('try-sponsor').onclick = () => void this.#run('try-message', () => this.#create())
    el('try-hosted').onclick = () => void this.#run('try-message', async () => {
      this.#clearSecret()
      const { sessionKey, merchant } = await api<{ sessionKey: Address; merchant: Address }>(`agent/?account=${this.#account}`)
      this.#choose({ sessionKey, hosted: true }, merchant)
    })
    el('try-own').onclick = () => {
      const key = generatePrivateKey()
      this.#choice = undefined
      this.#secretChoice = { sessionKey: privateKeyToAccount(key).address, hosted: false }
      el<HTMLTextAreaElement>('try-env').value = `BRAKE_ACCOUNT=${this.#account}\nBRAKE_SESSION_KEY=${key}\n`
      text('try-message', '')
      this.#render()
    }
    el('try-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(el<HTMLTextAreaElement>('try-env').value)
        text('try-message', 'Copied mcp.env. Save it somewhere private.')
      } catch {
        el<HTMLTextAreaElement>('try-env').select()
        text('try-message', 'Copy the selected values to your private mcp.env.')
      }
    }
    el('try-mcp-confirm').onclick = () => {
      const choice = this.#secretChoice
      this.#clearSecret()
      if (choice && this.#config?.merchant) this.#choose(choice, this.#config.merchant)
    }
    el('try-allowance').onsubmit = (event) => {
      event.preventDefault()
      void this.#run('try-message', () => this.#setAllowance(), false)
    }
    el('try-run').onclick = () => void this.#run('trip-message', () => this.#trip())
  }

  async start(account?: Address) {
    this.#ready = true
    this.#account = account
    this.#showAccount()
    this.#render()
    try {
      this.#config = await loadConfig()
      if (account && this.#config.agentConfigured) {
        const agent = await api<{ sessionKey: Address }>(`agent/?account=${account}`)
        this.#agent = agent.sessionKey
        if (this.#observedSession) this.observe(account, this.#observedSession)
      }
    } catch {
      text('try-availability', 'Demo account setup is temporarily unavailable.')
      text('try-message', 'Demo account setup is temporarily unavailable.')
      show('try-fallback', true)
    } finally {
      this.#render()
    }
  }

  static resume(account: string | null) {
    return account && account === localStorage.getItem(resumeKey) && isAddress(account) ? account : undefined
  }

  static reset() { localStorage.removeItem(resumeKey) }

  // The vault card sits inside the first step until the key exists.
  get keyStep() { return this.#ready && !this.#key }

  leave() {
    this.#ready = false
    this.#clearSecret()
    this.#render()
  }

  updateVault(key: SetupKey | undefined, canSign: boolean) {
    this.#key = key
    this.#canSign = canSign
    this.#render()
  }

  observe(account: Address, sessionKey: Address) {
    if (this.#account !== account) return
    this.#observedSession = sessionKey
    if (this.#allowance || !this.#agent || this.#agent !== sessionKey) return
    this.#choice = { sessionKey, hosted: true }
    this.#allowance = true
    this.#render()
  }

  async approved(account: Address, id: bigint, tx: Hash) {
    const full = this.#results.get('full')
    if (account !== this.#account || full?.pendingId !== id.toString()) return
    await this.#run('trip-message', async () => {
      this.#approvalTx = tx
      await this.#deliver('full', full)
      this.#finishTrip()
    })
  }

  #render() {
    const { sponsorConfigured, agentConfigured } = this.#config ?? {}
    show('try-intro', this.#ready)
    if (this.#config && !sponsorConfigured) text('try-availability', 'Funded demo accounts are unavailable right now.')
    show('try-create', this.#ready && !this.#account && Boolean(this.#key && sponsorConfigured))
    show('try-account', Boolean(this.#account))
    show('try-connect', Boolean(this.#account && this.#config?.merchant && !this.#allowance))
    show('try-hosted', Boolean(agentConfigured))
    show('try-mcp', Boolean(this.#secretChoice))
    show('try-allowance', Boolean(this.#choice && !this.#allowance))
    show('try-trip', this.#ready && this.#allowance && Boolean(this.#choice?.hosted))
    show('try-freeze-hint', this.#ready && this.#finished)
    for (const id of ['try-sponsor', 'try-hosted', 'try-own', 'try-run']) el<HTMLButtonElement>(id).disabled = this.#working
    el<HTMLButtonElement>('start-over').disabled = this.#working
    el<HTMLButtonElement>('account-load').disabled = this.#working
    el<HTMLButtonElement>('try-set').disabled = this.#working || !this.#canSign
    this.#renderSteps()
    this.#app.layout()
  }

  #renderSteps() {
    const done = [Boolean(this.#key), Boolean(this.#account), this.#allowance,
      this.#finished || this.#results.size === steps.length, this.#finished]
    const current = done.indexOf(false)
    stepIds.forEach((id, index) => {
      const status = done[index] ? 'complete' : index === current ? 'current' : 'upcoming'
      const item = el(id)
      item.dataset.status = status
      if (status === 'current') item.setAttribute('aria-current', 'step')
      else item.removeAttribute('aria-current')
      item.querySelector('.step-state')!.textContent = stepState[status]
    })
    const intro = el('try-intro')
    intro.dataset.agent = this.#choice && !this.#choice.hosted ? 'mcp' : 'demo'
    intro.toggleAttribute('data-started', Boolean(this.#account))
  }

  async #run(message: string, action: () => Promise<void>, wait = true) {
    if (this.#working) return
    this.#working = true
    const trip = message === 'trip-message'
    const row = el(trip ? 'trip-working' : 'try-working')
    const waiter = trip ? this.#tripWait : this.#tryWait
    row.toggleAttribute('data-busy', true)
    if (wait) waiter.start()
    this.#render()
    try { await action() } catch (error) {
      text(message, error instanceof Error ? error.message : 'Could not confirm. Try again.')
      if (!this.#account) show('try-fallback', true)
    } finally {
      this.#working = false
      row.toggleAttribute('data-busy', false)
      waiter.stop()
      this.#render()
    }
  }

  async #create() {
    if (!this.#key) return
    const progress = { created: 'Creating your account…', deposited: 'Adding gas…', funded: 'Sending demo funds…' }
    text('try-message', progress.created)
    let result: Sponsorship
    let shown: string = 'created'
    try {
      result = await confirm<Sponsorship, SetupPending>('sponsor/', this.#key, ({ step, transactions }) => {
        if (step !== shown) this.#tryWait.start()
        shown = step
        text('try-message', progress[step])
        this.#setupProofs(transactions)
      })
    } catch (error) {
      text('try-sponsor', 'Try again')
      throw error
    }
    this.#account = result.account
    localStorage.setItem(resumeKey, result.account)
    this.#showAccount()
    this.#setupProofs(result.transactions)
    text('try-message', result.status === 'existing' ? 'Existing account opened. Check its balance before continuing.' : 'Account setup confirmed.')
    this.#app.open(result.account)
  }

  #setupProofs(transactions: Sponsorship['transactions']) {
    for (const [tx, label] of [
      [transactions.created, 'Account created'],
      [transactions.deposited, 'Gas deposited'],
      [transactions.funded, 'tUSD8 funded'],
    ] as const) if (tx) this.#addProof(tx, label)
  }

  #showAccount() {
    if (!this.#account) return
    text('try-address', this.#account)
    el<HTMLAnchorElement>('try-address').href = `${explorer}/address/${this.#account}`
  }

  #addProof(tx: Hash, label: string) {
    if (this.#proofs.has(tx)) return
    this.#proofs.add(tx)
    const item = node('li')
    item.append(proof(tx, label))
    el('try-proof').append(item)
  }

  #clearSecret() {
    this.#secretChoice = undefined
    el<HTMLTextAreaElement>('try-env').value = ''
  }

  #choose(choice: Choice, merchant: Address) {
    this.#choice = choice
    if (choice.hosted) this.#agent = choice.sessionKey
    input('try-shop').value = merchant
    text('try-choice', choice.hosted ? 'Scripted demo agent connected.' : 'Your MCP agent is ready to connect.')
    text('try-message', '')
    this.#render()
  }

  async #setAllowance() {
    if (!this.#choice || !this.#account) return
    const perPaymentCap = cap(input('try-payment-cap').value.trim())
    const dailyCap = cap(input('try-daily-cap').value.trim())
    const shop = input('try-shop').value.trim()
    const days = input('try-expiry').valueAsNumber
    if (perPaymentCap > dailyCap) throw new Error('The daily limit must cover at least one payment.')
    if (!isAddress(shop) || shop === zeroAddress) throw new Error('Enter a valid shop address.')
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Enter an expiry between 1 and 365 days.')
    text('try-message', 'Waiting for your allowance approval to confirm…')
    const tx = await this.#app.allowance(this.#account, { sessionKey: this.#choice.sessionKey, perPaymentCap, dailyCap, days, shop: getAddress(shop) })
    if (tx) this.allowanceConfirmed(this.#account, tx)
    else text('try-message', 'See the operation status for your allowance.')
  }

  allowanceConfirmed(account: Address, tx: Hash) {
    if (this.#account !== account || !this.#choice) return
    this.#allowance = true
    this.#addProof(tx, 'Allowance confirmed')
    text('try-message', this.#choice.hosted ? 'Allowance confirmed. Your demo agent can shop.' : 'Allowance confirmed. Start your MCP server to connect your agent.')
    if (!this.#choice.hosted) Onboarding.reset()
    this.#render()
  }

  async #trip() {
    if (!this.#account) return
    for (const step of steps) {
      text('trip-message', { basic: 'Buying the basic report…', stranger: 'Trying an unfamiliar shop…', full: 'Requesting the full report…' }[step])
      if (!this.#results.has(step)) this.#tripWait.start()
      const result = this.#results.get(step) ?? await this.#confirmStep(this.#account, step)
      this.#results.set(step, result)
      this.#renderResult(step, result)
      if (step !== 'stranger' && result.outcome === 'Paid') await this.#deliver(step, result)
    }
    const full = this.#results.get('full')
    if (!full) return
    if (full.outcome === 'Queued' && full.pendingId) {
      // On reload, the original decision can still be queued even after approval.
      if (await this.#deliver('full', full, true)) {
        this.#finishTrip()
        return
      }
      text('trip-message', 'The full report is waiting for your vault-key approval.')
      this.#app.focus(this.#account, BigInt(full.pendingId))
    } else {
      this.#finishTrip()
    }
  }

  async #confirmStep(account: Address, step: Step) {
    const key = `qb-shopping/${account}/${step}`
    const body = { account, step }
    const saved = sessionStorage.getItem(key)
    try {
      const result = await confirm<Result, AgentPending>('agent/', saved ? { ...body, ...JSON.parse(saved) } : body, (pending) => {
        text('trip-message', 'Waiting for the network…')
        if (!pending.userOpHash) return
        const submission = { userOpHash: pending.userOpHash, transactionHash: pending.transactionHash }
        sessionStorage.setItem(key, JSON.stringify(submission))
        return { ...body, ...submission }
      })
      sessionStorage.removeItem(key)
      return result
    } catch (error) {
      text('try-run', 'Try again')
      if (error instanceof ApiError && !error.retryable) sessionStorage.removeItem(key)
      throw error
    }
  }

  #finishTrip() {
    text('trip-message', this.#delivered.has('full') ? 'Shopping trip complete.' : 'The shopping trip has ended. See the payment outcomes below.')
    show('try-run', false)
    this.#finished = true
    Onboarding.reset()
    this.#render()
  }

  #renderResult(step: Step, result: Result) {
    if (document.getElementById(`trip-${step}`)) return
    const item = node('li')
    item.id = `trip-${step}`
    const head = node('div', '', 'trip-head')
    const badge = node('span', outcomeLabel(result.outcome), 'pill')
    badge.dataset.state = result.outcome
    head.append(node('h4', { basic: 'Basic report', stranger: 'Unfamiliar shop', full: 'Full report' }[step]), badge)
    item.append(head)
    const explanation = reason(result)
    if (explanation) item.append(node('p', explanation, 'muted trip-reason'))
    if (result.tx) item.append(proof(result.tx, 'View transaction'))
    el('trip-results').append(item)
  }

  async #deliver(step: 'basic' | 'full', result: Result, waiting = false) {
    if (this.#delivered.has(step)) return true
    const query = new URLSearchParams({ account: this.#account!, tier: `demo-${step}`, ref: result.ref })
    const tx = step === 'full' && this.#approvalTx || (result.outcome === 'Paid' ? result.tx : undefined)
    if (tx) query.set('tx', tx)
    try {
      const { report, settlementTx } = await api<Report>(`report/?${query}`, undefined, {
        onRetry: () => text('trip-message', 'Still confirming…'),
        allowUnsettled: waiting && !tx,
      })
      const reportElement = reportContents(step === 'basic' ? 'Basic report' : 'Full report', report)
      if (settlementTx !== result.tx) reportElement.append(proof(settlementTx, 'View settlement'))
      el(`trip-${step}`).append(reportElement)
      this.#delivered.add(step)
      if (step === 'full') {
        const badge = el('trip-full').querySelector<HTMLElement>('.pill')!
        badge.textContent = 'Paid'
        badge.dataset.state = 'Paid'
        const originalReason = el('trip-full').querySelector('.trip-reason')
        if (originalReason) originalReason.textContent = 'You approved this payment.'
        el('trip-full').scrollIntoView({ block: 'center' })
      }
      return true
    } catch (error) {
      if (waiting && !tx && error instanceof ApiError && error.message === 'PaymentUnsettled') return false
      throw new Error('The report could not be retrieved yet. Run the trip again to retry delivery.')
    }
  }
}
