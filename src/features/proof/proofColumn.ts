/** The proof_path column of a payment row (SPEC 7.36); left out without a photo, so saving without one is as before. */
export function proofColumn(path: string | null | undefined): { proof_path?: string } {
  return path ? { proof_path: path } : {}
}
