/**
 * SPEC 7.38: the one date of a check-out, payment or expense a "Hanya input" member saves. Far from today it waits for
 * the same tick as the other warnings (useStayConfirm); other members' forms are as before. `also`: the form's other
 * questions, so one tick covers them all.
 */
import { useSimpleUi } from '../../components/ui/simpleUi'
import { entryDateWarning } from '../../domain/stayCheck'
import { todayISO } from '../../lib/format'
import { useStayConfirm, type StayConfirmState } from './useStayConfirm'

export function useEntryDateConfirm(what: Parameters<typeof entryDateWarning>[0], date: string, also: readonly (string | null)[] = []): StayConfirmState {
  const { simple } = useSimpleUi()
  const warnings = simple ? [...also, entryDateWarning(what, date, todayISO())] : []
  return useStayConfirm(warnings.filter((w) => w !== null))
}
