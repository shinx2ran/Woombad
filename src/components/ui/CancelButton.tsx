import { Button, type ButtonProps } from './Button'
import { useSimpleUi } from './simpleUi'

/**
 * "Batal" in a sheet's button row. A "Hanya input" member (SPEC 7.38) has "Kembali" at the top of every sheet, which
 * asks before it throws typed values away: a second way out under "Simpan" did not, and was one button too many.
 */
export function CancelButton({ variant = 'ghost', ...rest }: ButtonProps) {
  const { simple } = useSimpleUi()
  return simple ? null : <Button variant={variant} {...rest} />
}
