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
})
