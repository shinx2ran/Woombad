/**
 * Edge Function "check-proof" (SPEC 7.36): reads the proof photo of a payment with Claude and writes on every payment
 * that shares it whether it confirms the recorded amount (proof_status, proof_note, proof_checked_at; only the database
 * and this function set them, and owners/admins). A payment is never blocked or changed otherwise. What each billed
 * reply cost is recorded in scan_usage (SPEC 7.17, kind 'receipt'); the log keeps counts only, never what was read.
 *
 * The same shape as scan-ktp: a signed-in member of the organisation named in the request, any role (checked with the
 * caller's own token against organization_members, so RLS decides), verify_jwt = false because this project uses
 * publishable keys, the Claude key only in this function's secrets (ANTHROPIC_API_KEY; without it: 503
 * "not_configured"). The payments, the photo and the result go through the project's secret key, always limited to that
 * organisation. A payment already 'match' (marked by an owner/admin, or confirmed before) is left as it is.
 */
import Anthropic from 'npm:@anthropic-ai/sdk@1.6.0'
import { createClient } from 'npm:@supabase/supabase-js@2.119.0'
import { MAX_IMAGE_BASE64_CHARS, describeScanFailure, scanCost, usageRow, type ScanApiFailure, type ScanOutcome } from '../scan-nota/scan.ts'
import {
  PROOF_SCHEMA,
  PROOF_SYSTEM_PROMPT,
  PROOF_USER_TEXT,
  ProofOutputError,
  ProofRequestError,
  decideProof,
  imageType,
  parseProofOutput,
  parseProofRequest,
  type ProofRead,
} from './proof.ts'

const MODEL = 'claude-opus-5-5'
/** a refused request is re-run server-side on the model Anthropic recommends for that refusal category */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
const ALLOWED_ORIGINS = ['https://shinx2ran.github.io', 'http://localhost:5173', 'http://localhost:4173']

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}

function reply(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(req), 'Content-Type': 'application/json' } })
}

const fail = (req: Request, status: number, error: string, message: string) => reply(req, status, { error, message })

/** the project's publishable key (new key model), else the legacy anon key, else the key the app sent */
function publicKey(req: Request): string {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>
    if (keys.default) return keys.default
  } catch {
    /* not set: fall through */
  }
  return Deno.env.get('SUPABASE_ANON_KEY') ?? req.headers.get('apikey') ?? ''
}

/** the project's default secret key (new key model): bypasses RLS, server-side only, never logged or returned */
function secretKey(): string | null {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
    return keys.default || null
  } catch {
    return null
  }
}

/** carries only the secret key: with the member's token PostgREST would act as `authenticated` */
const adminClient = (url: string, key: string) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } })

/** run after the reply is sent; the runtime keeps the worker alive until the job settles (Supabase: background tasks) */
function inBackground(job: Promise<void>): void {
  const safe = job.catch((e) => console.error('check-proof usage not recorded', e instanceof Error ? e.message : String(e)))
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  if (runtime) runtime.waitUntil(safe)
}

function base64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req) })
  if (req.method !== 'POST') return fail(req, 405, 'method', 'Gunakan POST.')

  // ---- who is asking (before anything else: a stranger learns nothing and costs nothing) ----
  const authHeader = req.headers.get('Authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const apikey = publicKey(req)
  if (!token || token.startsWith('sb_') || !supabaseUrl || !apikey) return fail(req, 401, 'unauthorized', 'Silakan masuk lagi.')
  const sb = createClient(supabaseUrl, apikey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: userData, error: userError } = await sb.auth.getUser(token)
  if (userError || !userData.user) return fail(req, 401, 'unauthorized', 'Sesi berakhir. Silakan masuk lagi.')

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  const secret = secretKey()
  if (!apiKey || !secret) {
    return fail(req, 503, 'not_configured', 'Cek bukti bayar belum aktif: pemilik perlu memasang kunci di Supabase.')
  }

  // ---- what was sent ----
  let asked: { orgId: string; proofPath: string }
  try {
    asked = parseProofRequest(await req.json())
  } catch (err) {
    return fail(req, 400, 'bad_request', err instanceof ProofRequestError ? err.message : 'Permintaan tidak valid.')
  }
  const { orgId, proofPath } = asked

  // ---- a member of that organisation (RLS: members only see their own organisations' rows) ----
  const { data: member, error: memberError } = await sb
    .from('organization_members')
    .select('role')
    .eq('org_id', orgId)
    .eq('user_id', userData.user.id)
    .maybeSingle()
  if (memberError) return fail(req, 502, 'upstream', 'Tidak dapat memeriksa keanggotaan. Coba lagi.')
  if (!member) return fail(req, 403, 'forbidden', 'Anda bukan anggota kos ini.')

  // ---- the payments that share this photo, and the photo ----
  const admin = adminClient(supabaseUrl, secret)
  const { data: payments, error: paymentsError } = await admin
    .from('payments')
    .select('amount, paid_at, proof_status, proof_note')
    .eq('org_id', orgId)
    .eq('proof_path', proofPath)
  if (paymentsError) return fail(req, 502, 'upstream', 'Tidak dapat membaca pembayaran. Coba lagi.')
  if (!payments || payments.length === 0) return fail(req, 404, 'not_found', 'Tidak ada pembayaran dengan foto bukti ini.')
  // everything confirmed already: nothing to read, nothing to pay for
  if (payments.every((p) => p.proof_status === 'match')) {
    const total = payments.reduce((sum, p) => sum + Number(p.amount), 0)
    return reply(req, 200, { status: 'match', note: payments[0].proof_note ?? '', expected_total: total, read: null })
  }

  /** write the result on the payments not already 'match' (an owner may have marked them while the photo was read) */
  const save = async (status: string, note: string) => {
    const { error } = await admin
      .from('payments')
      .update({ proof_status: status, proof_note: note, proof_checked_at: new Date().toISOString() })
      .eq('org_id', orgId)
      .eq('proof_path', proofPath)
      .or('proof_status.is.null,proof_status.neq.match')
    if (error) console.error('check-proof save', error.code ?? '', error.message)
    return !error
  }
  const saveFailed = () => fail(req, 502, 'upstream', 'Hasil cek tidak dapat disimpan. Coba lagi.')
  const unreadable = async (note: string) => {
    const decision = decideProof({ kind: 'unreadable', amount: null, date: null, success: null, written_text: null, room_written: null }, payments)
    if (!(await save('unreadable', note))) return saveFailed()
    return reply(req, 200, { status: 'unreadable', note, expected_total: decision.expected_total, read: null })
  }

  const { data: file, error: downloadError } = await admin.storage.from('receipts').download(proofPath)
  if (downloadError || !file) return fail(req, 404, 'not_found', 'Foto bukti belum ada di server.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const mediaType = imageType(bytes)
  if (!mediaType) return unreadable('Berkas bukti bukan foto yang dapat dibaca, periksa sendiri.')
  const image = base64(bytes)
  if (image.length > MAX_IMAGE_BASE64_CHARS) return unreadable('Foto bukti terlalu besar untuk dibaca otomatis, periksa sendiri.')

  // ---- read the photo ----
  // one attempt that ends before the platform's 150 s request limit, so the person gets this function's own message
  const client = new Anthropic({ apiKey, timeout: 130_000, maxRetries: 0 })
  let response: Anthropic.Beta.Messages.BetaMessage
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 8000,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: PROOF_SCHEMA } },
      system: PROOF_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: image } },
            { type: 'text', text: PROOF_USER_TEXT },
          ],
        },
      ],
    })
  } catch (err) {
    const failure: ScanApiFailure =
      err instanceof Anthropic.APIConnectionTimeoutError
        ? { kind: 'timeout' }
        : err instanceof Anthropic.APIConnectionError
          ? { kind: 'connection' }
          : err instanceof Anthropic.APIError
            ? { kind: 'api', status: err.status ?? null, type: err.type, message: err.apiMessage }
            : { kind: 'other' }
    // never the image or the key: the SDK's own message, status and type only
    console.error('check-proof', failure.kind, failure.status ?? '', failure.type ?? '', err instanceof Error ? err.message : String(err))
    const replyFor = describeScanFailure(failure)
    return fail(req, replyFor.status, replyFor.error, replyFor.message)
  }

  // every reply that came back is recorded before any return below (a refusal that is not billed, at US$0)
  const cost = scanCost(response, MODEL)
  const userId = userData.user.id
  const record = (outcome: ScanOutcome, read: ProofRead | null = null) => {
    console.log(
      'check-proof usage',
      JSON.stringify({
        outcome,
        model: cost.model,
        input_tokens: cost.input_tokens,
        output_tokens: cost.output_tokens,
        cost_usd: cost.cost_usd,
        fell_back: cost.fell_back,
      }),
    )
    // scan_usage.kind has no value of its own for this: a payment's proof is a receipt
    const row = usageRow(orgId, userId, cost, outcome, read ? { kind: 'receipt', lines: 1 } : null)
    inBackground(
      (async () => {
        const { error } = await admin.from('scan_usage').insert(row).abortSignal(AbortSignal.timeout(5_000))
        if (error) console.error('check-proof usage not recorded', error.code ?? '', error.message)
      })(),
    )
  }

  if (response.stop_reason === 'refusal') {
    record('refused')
    return unreadable('Foto bukti tidak dapat dibaca otomatis, periksa sendiri.')
  }
  if (response.stop_reason === 'max_tokens') {
    record('max_tokens')
    return fail(req, 502, 'upstream', 'Pembacaan terpotong. Coba lagi.')
  }
  const textBlock = response.content.find((b) => b.type === 'text')
  if (!textBlock || textBlock.type !== 'text') {
    record('invalid')
    return fail(req, 502, 'upstream', 'Hasil baca kosong. Coba lagi.')
  }
  let read: ProofRead
  try {
    read = parseProofOutput(JSON.parse(textBlock.text))
  } catch (err) {
    // a JSON.parse message quotes the text it failed on: only our own messages are logged
    console.error('check-proof output', err instanceof ProofOutputError ? err.message : 'not JSON')
    record('invalid')
    return fail(req, 502, 'upstream', 'Hasil baca tidak lengkap. Coba lagi.')
  }
  record('ok', read)

  const decision = decideProof(read, payments)
  if (!(await save(decision.status, decision.note))) return saveFailed()
  return reply(req, 200, { status: decision.status, note: decision.note, expected_total: decision.expected_total, read })
})
