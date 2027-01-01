/** Feature not deployed yet: the app went out before supabase/schema.sql (with the waitlist table) was re-run. */
export const NOT_DEPLOYED_RE = /waitlist|PGRST205|schema cache|does not exist/i
export const NOT_DEPLOYED_MESSAGE = 'Minta operator menjalankan ulang supabase/schema.sql, lalu buka halaman ini lagi.'
