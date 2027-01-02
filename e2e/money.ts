import { expect, type Locator } from '@playwright/test'

/**
 * Fill a MoneyInput and make sure the amount is what the field holds. The check-in form refills "Total bayar" with
 * rate × nights a moment after the nights change; when that lands between fill's select-all and its insert, the typed
 * digits are appended to the default ("200.000360.000"). Seen about once in 40 runs, also in CI. A person cannot type
 * that fast, so the form is right and the test waits: fill again until the field shows the amount.
 */
export async function fillMoney(input: Locator, digits: string): Promise<void> {
  const shown = Number(digits).toLocaleString('id-ID')
  await expect(async () => {
    await input.fill(digits)
    await expect(input).toHaveValue(shown, { timeout: 500 })
  }).toPass({ timeout: 10_000 })
}

/**
 * The tick under a check-in's warnings. Mode Demo's empty rooms cost Rp 100.000 a night, so the Rp 180.000 that the
 * specs type is 1,8x the rate and waits for it (domain/stayCheck).
 */
export async function tickStayCheck(form: Locator): Promise<void> {
  await form.getByRole('checkbox', { name: 'Saya sudah periksa, tetap simpan' }).check()
}
