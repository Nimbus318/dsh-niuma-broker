export function handleRadioGroupKeyDown(event, value, onChange) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const options = Array.from(event.currentTarget.querySelectorAll('[role="radio"]'))
  const current = options.findIndex(option => option.value === value)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
    : (current + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length
  onChange(options[next].value)
  options[next].focus()
}
