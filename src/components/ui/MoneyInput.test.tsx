// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MoneyInput } from './MoneyInput'
import { SimpleUiContext } from './simpleUi'

function Field({ start = 0 }: { start?: number }) {
  const [value, setValue] = useState(start)
  return (
    <>
      <MoneyInput label="Jumlah" value={value} onChange={setValue} />
      <output>{value}</output>
    </>
  )
}
const type = (value: string) => fireEvent.change(screen.getByLabelText('Jumlah'), { target: { value } })
const shown = () => [(screen.getByLabelText('Jumlah') as HTMLInputElement).value, screen.getByRole('status').textContent]

afterEach(cleanup)

const focused = (simple: boolean) => {
  render(
    <SimpleUiContext.Provider value={{ simple, showSaved: () => {} }}>
      <Field start={120_000} />
    </SimpleUiContext.Provider>,
  )
  const input = screen.getByLabelText('Jumlah') as HTMLInputElement
  input.setSelectionRange(input.value.length, input.value.length)
  fireEvent.focus(input)
  return [input.selectionStart, input.selectionEnd]
}

describe('MoneyInput', () => {
  it('for a "Hanya input" member tapping a filled amount selects it all, so typing replaces it', () => {
    expect(focused(true)).toEqual([0, '120.000'.length])
    cleanup()
    expect(focused(false)).toEqual([7, 7])
  })


  it('a pasted amount with its sen is the amount itself', () => {
    render(<Field />)
    type('Rp 250.000,00')
    expect(shown()).toEqual(['250.000', '250000'])
  })

  it('a minus sign is dropped: no field takes a negative amount', () => {
    render(<Field />)
    type('-100.000')
    expect(shown()).toEqual(['100.000', '100000'])
  })

  it('a key held down: digits beyond any amount of this kos are not taken, what was typed stays', () => {
    render(<Field start={99_999_999_999} />)
    type('99.999.999.9990')
    expect(shown()).toEqual(['99.999.999.999', '99999999999'])
    type('9.999.999.999')
    expect(shown()).toEqual(['9.999.999.999', '9999999999'])
  })

  /** what a phone keyboard does: the caret placed, then one key */
  const key = (what: string) => {
    const input = screen.getByLabelText('Jumlah') as HTMLInputElement
    const [from, to] = [input.selectionStart!, input.selectionEnd!]
    const start = what === 'Backspace' && from === to ? from - 1 : from
    const typed = what === 'Backspace' ? '' : what
    const raw = input.value.slice(0, start) + typed + input.value.slice(to)
    const caret = start + typed.length
    // the browser changes the value and moves the caret before React hears of it
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, raw)
    input.setSelectionRange(caret, caret)
    fireEvent.input(input)
  }
  const at = (position: number) => {
    const input = screen.getByLabelText('Jumlah') as HTMLInputElement
    input.focus()
    input.setSelectionRange(position, position)
  }
  const caret = () => (screen.getByLabelText('Jumlah') as HTMLInputElement).selectionStart

  it('one digit corrected in the middle stays the middle: the first of 1.040.000 becomes 2', () => {
    render(<Field start={1_040_000} />)
    at(1)
    key('Backspace')
    // the zero left in front is still there while she types, or the next digit would make 240.000
    expect(shown()).toEqual(['040.000', '40000'])
    expect(caret()).toBe(0)
    key('2')
    expect(shown()).toEqual(['2.040.000', '2040000'])
    expect(caret()).toBe(1)
  })

  it('digits typed and deleted in the middle keep the caret beside them', () => {
    render(<Field start={150_000} />)
    at(1)
    key('2')
    expect(shown()).toEqual(['1.250.000', '1250000'])
    expect(caret()).toBe(3)
    key('Backspace')
    expect(shown()).toEqual(['150.000', '150000'])
    expect(caret()).toBe(1)
  })

  it('Backspace over a separator dot moves past it, so the next one takes the digit', () => {
    render(<Field start={1_500_000} />)
    at(2)
    key('Backspace')
    expect(shown()).toEqual(['1.500.000', '1500000'])
    expect(caret()).toBe(1)
  })

  it('typed at the end: leading zeros go, and the caret stays at the end', () => {
    render(<Field />)
    at(0)
    key('0')
    key('5')
    key('0')
    expect(shown()).toEqual(['50', '50'])
    expect(caret()).toBe(2)
  })

  it('leaving the field writes the amount without the zero in front', () => {
    render(<Field start={1_040_000} />)
    at(1)
    key('Backspace')
    fireEvent.blur(screen.getByLabelText('Jumlah'))
    expect(shown()).toEqual(['40.000', '40000'])
  })
})
