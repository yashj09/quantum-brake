// Copy buttons on code blocks. Each button copies the <pre> in its own .code block.
const announce = document.createElement('p')
announce.className = 'visually-hidden'
announce.setAttribute('role', 'status')
document.body.append(announce)

async function write(text, pre) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Older or locked-down browsers: select the block so the visitor can copy it by hand.
    const range = document.createRange()
    range.selectNodeContents(pre)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    return false
  }
}

for (const button of document.querySelectorAll('.code .copy')) {
  const pre = button.closest('.code').querySelector('pre')
  const label = button.querySelector('.copy-text')
  let timer = 0
  button.hidden = false
  button.addEventListener('click', async () => {
    const copied = await write(pre.textContent.trimEnd() + '\n', pre)
    clearTimeout(timer)
    if (copied) {
      button.dataset.copied = ''
      label.textContent = 'Copied'
      announce.textContent = 'Copied to the clipboard.'
    } else {
      announce.textContent = 'Copy is blocked here. The text is selected; press Control or Command and C.'
    }
    timer = setTimeout(() => {
      delete button.dataset.copied
      label.textContent = 'Copy'
      announce.textContent = ''
    }, 2000)
  })
}
