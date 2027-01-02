/**
 * SPEC 7.38: after a save that was refused, the first field of the topmost sheet that says what is wrong takes the
 * focus and is brought into view: on a phone it is often off screen, above the button that was just tapped.
 */
export function focusFirstInvalid(): void {
  const sheets = document.querySelectorAll('[role="dialog"] .modal-panel')
  const found = sheets[sheets.length - 1]?.querySelector('[data-invalid]')
  if (!found) return
  found.querySelector<HTMLElement>('input, select, textarea')?.focus()
  found.scrollIntoView?.({ block: 'center' })
}
