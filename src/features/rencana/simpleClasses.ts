/**
 * Class lists of the "Hanya input" daftar tunggu screens (large text, buttons of at least 56px, contrast of at least
 * 7:1). The text-lg / text-xl on fields also keeps index.css from shrinking them to 16px on an iPhone.
 */
const BUTTON = 'flex min-h-14 items-center justify-center gap-2 rounded-xl px-4 py-2 text-center font-semibold focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-400 disabled:cursor-not-allowed disabled:opacity-70'

export const PRIMARY_BUTTON = `${BUTTON} min-h-16 w-full bg-brand-800 text-xl text-white active:bg-brand-900`
export const SECONDARY_BUTTON = `${BUTTON} w-full border-2 border-slate-500 bg-white text-lg text-slate-900 active:bg-slate-100`
/** cancelling: another look, not as wide as the main action */
export const DANGER_BUTTON = `${BUTTON} w-auto border-2 border-red-800 bg-white text-lg text-red-800 active:bg-red-50`
export const FIELD_INPUT =
  'h-14 w-full rounded-xl border-2 border-slate-500 bg-white px-4 text-xl text-slate-900 placeholder:text-slate-500 focus:border-brand-800 focus:outline-none focus:ring-4 focus:ring-brand-200'
export const FIELD_LABEL = 'text-lg font-semibold text-slate-900'
export const FIELD_ERROR = 'text-lg font-semibold text-red-800'
